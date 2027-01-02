// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Many threads working at once on one install, against the built API as its own process.
 * Timings are recorded, never asserted. Small by default; `pnpm --filter prismalens test:load`
 * runs the full size, alone.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { cpus, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { launcherStopMessage } from "./support/helpers-projects.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { seedFinishedThreads } from "./support/seed-threads.js";

const SIZES = {
	small: { working: 20, threads: 100, deadlineMs: 3 * 60_000 },
	full: { working: 200, threads: 1_000, deadlineMs: 20 * 60_000 },
} as const;
const SIZE = process.env.PRISMALENS_LOAD === "full" ? "full" : "small";
const { working, threads, deadlineMs } = SIZES[SIZE];
const PROJECTS = 5;
/** One pass of `sessions/load.json`: five text chunks, then a tool call with its result. */
const PASSES = Array.from({ length: 40 }, (_, i) => {
	const chunks = [1, 2, 3, 4, 5].map((part) => `c${i + 1}.${part}`);
	return { chunks, result: `r${i + 1}`, call: `toolu_load_${i + 1}` };
});
const EMITTED = PASSES.flatMap((p) => [...p.chunks, p.result]);
/** A turn's whole stored record, each event as its kind, stamps and tool call. */
const RECORD = [
	"session_opened",
	"operator_message",
	"turn_input",
	...PASSES.flatMap((p) => [
		`agent_step ${p.chunks.join(" ")} ${p.call}`,
		`agent_step ${p.call}`,
		`tool_result ${p.result} ${p.call}`,
	]),
	"message_received",
	"harness_tools",
	"branch_done",
];
const STAMP = /\[([cr][\d.]+)@(\d{13})\]/g;
const GO = "load-go";

// The run is in the hook, under its own deadline; each test only compares what it read.
vi.setConfig({ testTimeout: 5_000 });

const pl = new ScenarioApp();
const HOME = process.env.PRISMALENS_HOME as string;
const LOGS = join(HOME, "logs");
const MEMORY = join(pl.workspace, "peak-rss-kb");
const MAIN = resolve("dist/src/bootstrap/main.js");
const PROBE = pathToFileURL(
	resolve("test/scenarios/support/load-memory.mjs"),
).href;

let child: ChildProcess | undefined;
let output = "";
const outcome = {
	statuses: [] as string[],
	stored: [] as string[][],
	storedSeqs: [] as number[][],
	streamed: [] as string[][],
	streamsDone: [] as boolean[],
	lostOnStream: 0,
	databaseTimeouts: [] as string[],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startApi(): Promise<void> {
	const free = createServer().listen(0, "127.0.0.1");
	await once(free, "listening");
	const { port } = free.address() as AddressInfo;
	free.close();
	await once(free, "close");
	const app = spawn(process.execPath, ["--import", PROBE, MAIN], {
		env: {
			...process.env,
			NODE_ENV: "production",
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_LOG_LEVEL: "warn",
			PRISMALENS_LOG_CONSOLE: "quiet",
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			LOAD_MEMORY_FILE: MEMORY,
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		windowsHide: true,
	});
	child = app;
	app.stdout?.on("data", (chunk) => (output += String(chunk)));
	app.stderr?.on("data", (chunk) => (output += String(chunk)));
	pl.url = `http://127.0.0.1:${port}`;
	await eventually(
		async () => {
			if (app.exitCode !== null) throw new Error(`it exited: ${output}`);
			return fetch(`${pl.url}/health`).then(
				(res) => res.status,
				() => null,
			);
		},
		(status) => status === 200,
		"PrismaLens to serve",
		90_000,
	);
}

async function stopApi(): Promise<void> {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	const exited = once(child, "exit");
	child.send(await launcherStopMessage());
	const forced = setTimeout(() => child?.kill("SIGKILL"), 30_000);
	await exited;
	clearTimeout(forced);
}

/** Streams open at most 10 a second per client, so a run opens its own at that pace. */
let nextStream = 0;
async function streamSlot(): Promise<void> {
	const at = Math.max(performance.now(), nextStream);
	nextStream = at + 110;
	await sleep(at - performance.now());
}

const latencies = new Map<string, number>();
let lostOnStream = 0;
let reconnects = 0;

/**
 * Reads one thread's live stream until its `done`, noting when each stamp first arrives. A dropped
 * or refused connection is opened again from its cursor, as a browser does.
 */
async function follow(
	id: string,
	opened: () => void,
	signal: AbortSignal,
): Promise<boolean> {
	let cursor = "";
	let counted = false;
	while (!signal.aborted) {
		await streamSlot();
		try {
			const res = await pl.fetchRaw(
				`${threadPath(id)}/stream?v=2${cursor ? `&after=${cursor}` : ""}`,
				signal,
			);
			if (!res.ok || !res.body)
				throw new Error(`stream answered ${res.status}`);
			if (!counted) opened();
			counted = true;
			let pending = "";
			for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
				const now = Date.now();
				const frames = (pending + chunk).split("\n\n");
				pending = frames.pop() as string;
				for (const frame of frames) {
					cursor = /^id: (.*)$/m.exec(frame)?.[1] ?? cursor;
					for (const [, mark, sent] of frame.matchAll(STAMP)) {
						const key = `${id} ${mark}`;
						if (!latencies.has(key)) latencies.set(key, now - Number(sent));
					}
					if (frame.startsWith("event: done") || frame.includes("\nevent: done")) {
						lostOnStream += Number(/"lost":(\d+)/.exec(frame)?.[1] ?? 0);
						return true;
					}
				}
			}
		} catch {
			if (signal.aborted) break;
		}
		reconnects++;
		await sleep(1_000);
	}
	return false;
}

async function storedEvents(id: string): Promise<CanonicalEvent[]> {
	const events: CanonicalEvent[] = [];
	let cursor: number | null = null;
	do {
		const page: { events: CanonicalEvent[]; nextCursor: number | null } =
			await pl.api(
				`${threadPath(id)}/events?limit=200${cursor === null ? "" : `&cursor=${cursor}`}`,
			);
		events.push(...page.events);
		cursor = page.nextCursor;
	} while (cursor !== null);
	return events;
}

/** Warnings and errors from the log files; the process's output repeats them, so it isn't counted. */
const logged = () =>
	readdirSync(LOGS)
		.flatMap((file) => readFileSync(join(LOGS, file), "utf8").split("\n"))
		.filter((line) => /"level":(40|50|60|"warn"|"error"|"fatal")/.test(line));

/** A stored event as `RECORD` writes it. */
function signature(event: CanonicalEvent): string {
	const stamps = [...JSON.stringify(event).matchAll(STAMP)].map(([, m]) => m);
	const calls =
		event.kind === "agent_step"
			? event.toolCalls.map((call) => call.toolCallId)
			: event.kind === "tool_result"
				? [(event.result as { toolCallId: string }).toolCallId]
				: [];
	return [event.kind, ...stamps, ...calls].join(" ");
}
const DB_TIMEOUT =
	/SQLITE_BUSY|database is locked|P1008|P2024|P2028|P2034|Transaction API error|Operation has timed out/;
const RETRIED_WRITE = /Durable event flush failed/;
const FAILED_WRITE =
	/Status write .* failed|Settling job .* failed|dropped \d+ event|lost event|Could not record/;

const percentile = (sorted: number[], p: number) =>
	sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;

async function run(): Promise<void> {
	await pl.boot();
	await pl.api("/settings/harness", {
		method: "PATCH",
		// Titles off: the thread namer would open a second agent beside each turn.
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
	const projectIds: string[] = [];
	for (let i = 1; i <= PROJECTS; i++)
		projectIds.push((await pl.projectWithRepo(`load-${i}`)).id);
	const ids = await seedFinishedThreads(pl, {
		total: threads,
		chats: working,
		projectIds,
		home: HOME,
	});
	await pl.stop();
	await startApi();

	const giveUp = AbortSignal.timeout(deadlineMs);
	const startedAt = performance.now();
	const posted = await Promise.allSettled(
		ids.map((id) =>
			pl.api(`${threadPath(id)}/messages`, {
				method: "POST",
				body: { text: `Look into the slow list. fake-session:load ${GO}` },
			}),
		),
	);
	const refused = posted.filter((p) => p.status === "rejected");
	let open = 0;
	const streams = ids.map((id) => follow(id, () => open++, giveUp));
	const prompts = join(pl.fakeState, "prompts.jsonl");
	const prompted = () =>
		existsSync(prompts)
			? readFileSync(prompts, "utf8").split("\n").filter(Boolean).length
			: 0;
	// Every agent holds its turn until all are up and watched, then they stream together.
	while (
		(prompted() < working - refused.length || open < working) &&
		!giveUp.aborted
	)
		await sleep(250);
	const agentsUp = prompted();
	const holdMs = performance.now() - startedAt;

	const listMs: number[] = [];
	let listFailures = 0;
	const releasedAt = performance.now();
	releaseRun(GO, pl.fakeState);
	let finished = false;
	const reading = (async () => {
		while (!finished) {
			const before = performance.now();
			await pl.api("/threads/feed").then(
				() => listMs.push(performance.now() - before),
				() => listFailures++,
			);
			await sleep(500);
		}
	})();
	const streamsDone = await Promise.all(streams);
	let statuses: string[] = [];
	do {
		statuses = await Promise.all(ids.map(async (id) => (await pl.thread(id)).status));
		if (statuses.every((s) => s !== "running" && s !== "pending")) break;
		await sleep(500);
	} while (!giveUp.aborted);
	const wallMs = performance.now() - releasedAt;
	finished = true;
	await reading;

	const records = await Promise.all(ids.map(storedEvents));
	await sleep(1_000);
	const peakKb = Number(readFileSync(MEMORY, "utf8"));
	await stopApi();

	const lines = logged();
	outcome.statuses = statuses;
	outcome.stored = records.map((events) => events.map(signature));
	outcome.storedSeqs = records.map((events) => events.map((e) => e.seq));
	outcome.streamed = ids.map((id) =>
		EMITTED.filter((mark) => latencies.has(`${id} ${mark}`)),
	);
	outcome.streamsDone = streamsDone;
	outcome.lostOnStream = lostOnStream;
	outcome.databaseTimeouts = lines.filter((line) => DB_TIMEOUT.test(line));

	const arrival = [...latencies.values()].sort((a, b) => a - b);
	const list = [...listMs].sort((a, b) => a - b);
	const secs = (ms: number) => Number((ms / 1000).toFixed(1));
	const table = {
		"threads seeded": threads,
		"turns started at once": working,
		"agent processes prompted": agentsUp,
		"messages refused": refused.length,
		"turns completed": statuses.filter((s) => s === "completed").length,
		"stamps emitted": working * EMITTED.length,
		"stamps stored": [...JSON.stringify(records).matchAll(STAMP)].length,
		"stamps seen on the stream": latencies.size,
		"events stored": records.flat().length,
		"emit to stream, median ms": percentile(arrival, 0.5),
		"emit to stream, p95 ms": percentile(arrival, 0.95),
		"emit to stream, worst ms": arrival.at(-1),
		"thread list reads": list.length,
		"thread list read, median ms": Math.round(percentile(list, 0.5)),
		"thread list read, worst ms": Math.round(list.at(-1) ?? Number.NaN),
		"thread list reads failed": listFailures,
		"stream opens retried": reconnects,
		"database timeouts": outcome.databaseTimeouts.length,
		"event writes retried": lines.filter((l) => RETRIED_WRITE.test(l)).length,
		"writes failed for good": lines.filter((l) => FAILED_WRITE.test(l)).length,
		"events lost (stream's count)": lostOnStream,
		"start until all agents held, s": secs(holdMs),
		"release until all turns finished, s": secs(wallMs),
		"backend peak memory, MB": Math.round(peakKb / 1024),
	};
	const machine = {
		platform: process.platform,
		cores: cpus().length,
		memoryGb: Math.round(totalmem() / 1024 ** 3),
	};
	// The run's own output, which vitest would otherwise fold away.
	process.stdout.write(
		`\nLoad, ${SIZE} (${machine.platform}, ${machine.cores} cores, ${machine.memoryGb} GB)\n${Object.entries(
			table,
		)
			.map(([k, v]) => `| ${k} | ${v} |`)
			.join("\n")}\n`,
	);
	mkdirSync("reports/load", { recursive: true });
	writeFileSync(
		`reports/load/${SIZE}.json`,
		`${JSON.stringify({ size: SIZE, machine, results: table, statuses, warnings: lines.slice(0, 200), output: output.slice(-20_000) }, null, "\t")}\n`,
	);
}

beforeAll(run, deadlineMs + 5 * 60_000);

afterAll(async () => {
	await stopApi();
	await pl.dispose();
}, 120_000);

describe(`${working} threads working at once over ${threads}`, () => {
	it(`finishes every one of the ${working} turns`, () => {
		expect(outcome.statuses).toEqual(Array(working).fill("completed"));
	});

	it("stores every emitted event once and in order", () => {
		expect(outcome.stored).toEqual(Array(working).fill(RECORD));
		expect(outcome.storedSeqs).toEqual(
			Array(working).fill([...RECORD.keys()]),
		);
	});

	it("delivers every emitted event on its thread's stream, to its end", () => {
		expect(outcome.streamed).toEqual(Array(working).fill(EMITTED));
		expect(outcome.streamsDone).toEqual(Array(working).fill(true));
		expect(outcome.lostOnStream).toBe(0);
	});

	it("times out no database call", () => {
		expect(outcome.databaseTimeouts).toEqual([]);
	});
});

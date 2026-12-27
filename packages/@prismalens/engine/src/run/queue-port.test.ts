// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A run that takes its messages from a stored queue, over the fake agent. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanonicalEvent, JobMessageContext } from "@prismalens/contracts/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type QueuePort, runInvestigation, type SteerLine } from "./investigate.js";

type Options = Parameters<typeof runInvestigation>[0];
type End = Parameters<QueuePort["ended"]>[1];

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "fake-acp-harness.mjs");
const A = "aaaaaaaa-1111-4222-8333-444455556666";
const B = "bbbbbbbb-1111-4222-8333-444455556666";
const person = { kind: "person" } as const;
const line = (id: string, text: string, over: Partial<SteerLine> = {}): SteerLine => ({ id, text, origin: person, ...over });

const dirs: string[] = [];
const tmp = (name: string) => {
	const dir = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A queue of `lines` that records each call with how many prompts the agent had received by then. */
function harness(lines: SteerLine[]) {
	const methods = join(tmp("methods"), "methods.jsonl");
	const received = () =>
		existsSync(methods)
			? readFileSync(methods, "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l) as { method: string; params: { prompt?: { type: string; text?: string }[] } })
			: [];
	const prompts = () => received().filter((r) => r.method === "session/prompt").map((r) => r.params.prompt ?? []);
	const log: unknown[] = [];
	const ends: { ids: string[]; end: End }[] = [];
	const starts: number[] = [];
	/** Ends of turns that carried none of the queue's messages, by the prompts the agent had then. */
	const emptyEnds: number[] = [];
	const port: QueuePort = {
		claim: async () => {
			const next = lines.shift() ?? null;
			log.push(["claim", next?.id ?? null, prompts().length]);
			return next;
		},
		started: async (ids, turnId) => {
			// A turn that carries none of the queue's messages is told too.
			if (!ids.length) return;
			starts.push(turnId);
			log.push(["started", ids, prompts().length]);
		},
		ended: async (ids, end) => {
			if (!ids.length) {
				emptyEnds.push(prompts().length);
				return;
			}
			ends.push({ ids, end });
			log.push(["ended", ids, prompts().length]);
		},
		onInterrupt: () => () => {},
	};
	return { methods, received, prompts, log, ends, emptyEnds, starts, port };
}
type Harness = ReturnType<typeof harness>;

async function run(q: Harness, extra: Partial<Options> = {}, env: Record<string, string> = {}, mode = "resume") {
	const events: CanonicalEvent[] = [];
	for await (const event of runInvestigation({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { thread: { subject: "none" } },
		harness: "opencode",
		descriptor: {
			binary: process.execPath,
			acpArgs: () => [FAKE],
			acpEnv: ({ configDir }: { configDir: string }) => ({ FAKE_MARKER: configDir }),
			configFiles: () => ({ "marker.json": "{}" }),
		},
		cwd: tmp("clone"),
		runDir: tmp("run"),
		env: { ...process.env, FAKE_MODES: "build=Build", FAKE_ACP_MODE: mode, FAKE_RECORD_METHODS: q.methods, ...env },
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
		kind: "chat",
		brief: "hello",
		queue: q.port,
		...extra,
	}))
		events.push(event);
	return events;
}

const operator = (events: CanonicalEvent[]) => events.flatMap((e) => (e.kind === "operator_message" ? [e] : []));
const said = (events: CanonicalEvent[]) => operator(events).map((e) => [e.messageId ?? null, e.text, e.delivered]);
const textOf = (parts: { type: string; text?: string }[] | undefined) => (parts ?? []).map((p) => p.text ?? "").join("");
const followUp = { sessionId: "ses_old", heads: [], text: "NOT SENT", mode: "queue" } satisfies Options["resume"];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("one message a turn", () => {
	it("claims, starts, prompts and ends each message before claiming the next, then completes", async () => {
		const q = harness([line(A, "alpha"), line(B, "beta")]);
		const turns: number[] = [];

		const events = await run(q, {
			onTurn: async (phase, turnId) => {
				if (phase === "start") turns.push(turnId);
			},
		});

		expect(q.log).toEqual([
			["claim", A, 1],
			["started", [A], 1],
			["ended", [A], 2],
			["claim", B, 2],
			["started", [B], 2],
			["ended", [B], 3],
			["claim", null, 3],
		]);
		expect(q.starts).toEqual(turns.slice(1));
		expect(q.prompts().slice(1)).toEqual([[{ type: "text", text: "alpha" }], [{ type: "text", text: "beta" }]]);
		expect(q.ends.map((e) => e.end)).toEqual([
			{ sent: true, outcome: "done" },
			{ sent: true, outcome: "done" },
		]);
		expect(events.at(-1)?.kind).toBe("branch_done");
	}, 30_000);

	it("tells the queue that an opening turn ended which carried none of its messages", async () => {
		const q = harness([line(A, "alpha")]);

		await run(q);

		expect(q.emptyEnds).toEqual([1]);
		expect(q.log[0]).toEqual(["claim", A, 1]);
	}, 30_000);

	it("sends a slash command as its own prompt, alone", async () => {
		const q = harness([line(A, "alpha"), line(B, "/review the diff")]);

		await run(q);

		expect(q.prompts().slice(1)).toEqual([
			[{ type: "text", text: "alpha" }],
			[{ type: "text", text: "/review the diff" }],
		]);
	}, 30_000);

	it("starts and ends a slash command that opens a run on its own turn, after the quote's lead prompt", async () => {
		const q = harness([line(A, "/review the diff", { context: { addendum: "> quoted" } })]);
		const turns: number[] = [];

		const events = await run(q, {
			opensFromQueue: true,
			onTurn: async (phase, turnId) => {
				if (phase === "start") turns.push(turnId);
			},
		});

		const prompts = q.prompts().map(textOf);
		expect(prompts).toEqual([expect.stringContaining("> quoted"), "/review the diff"]);
		expect(prompts[0]).not.toContain("/review the diff");
		expect(q.log).toEqual([
			["claim", A, 0],
			["started", [A], 1],
			["ended", [A], 2],
			["claim", null, 2],
		]);
		expect(turns).toHaveLength(2);
		expect(q.starts).toEqual([turns[1]]);
		expect(q.ends).toEqual([{ ids: [A], end: { sent: true, outcome: "done", commandRan: true } }]);
		expect(said(events)).toEqual([[A, "/review the diff", true]]);
	}, 30_000);

	it("writes a claimed line marked now with mode now", async () => {
		const q = harness([line(A, "alpha", { now: true })]);

		const events = await run(q);

		expect(operator(events).map((e) => [e.messageId ?? null, e.mode])).toEqual([
			[null, "queue"],
			[A, "now"],
		]);
	}, 30_000);
});

describe("a run that opens from the queue", () => {
	const file = () => {
		const path = join(tmp("files"), "a.log");
		writeFileSync(path, "ERROR pool");
		return { id: "0b3c2f1e-1111-4222-8333-444455556666", name: "a.log", mimeType: "text/plain", size: 10, path };
	};
	const context: JobMessageContext = {
		quotes: [{ source: { threadId: "22222222-2222-4222-8222-222222222222", kind: "transcript" }, text: "pool" }],
		references: [{ kind: "file", id: "src/pool.ts", label: "pool.ts" }],
		addendum: "> pool",
	};

	it.each([
		{ name: "a first run", extra: {}, env: {} as Record<string, string> },
		{ name: "a follow-up", extra: { resume: followUp }, env: { FAKE_LOAD_SESSION: "1" } },
	])("claims after the session opens and prompts with the claimed message on $name", async ({ extra, env }) => {
		const attachment = file();
		const origin = { kind: "thread", id: "t-9", name: "Helper" } as const;
		const q = harness([line(A, "claimed words", { origin, attachments: [attachment], context })]);

		const events = await run(q, { opensFromQueue: true, onSession: () => q.log.push("session"), ...extra }, env);

		expect(q.log.slice(0, 2)).toEqual(["session", ["claim", A, 0]]);
		expect(q.prompts()).toHaveLength(1);
		const prompt = textOf(q.prompts()[0]);
		for (const part of ["claimed words", "ERROR pool", "> pool"]) expect(prompt).toContain(part);
		expect(prompt).not.toContain("NOT SENT");
		expect(prompt).not.toContain("hello");
		const { path: _path, ...ref } = attachment;
		expect(operator(events)).toHaveLength(1);
		expect(operator(events)[0]).toMatchObject({
			messageId: A,
			text: "claimed words",
			origin,
			delivered: true,
			attachments: [ref],
			quotes: context.quotes,
			references: context.references,
		});
		expect(events.flatMap((e) => (e.kind === "message_received" ? [e.messageIds] : []))).toEqual([[A]]);
	}, 30_000);

	it("writes the claimed message with mode now when it was marked now", async () => {
		const q = harness([line(A, "alpha", { now: true })]);

		const events = await run(q, { opensFromQueue: true });

		expect(operator(events).map((e) => [e.messageId, e.mode])).toEqual([[A, "now"]]);
	}, 30_000);

	it.each([
		["a new session", {}, {} as Record<string, string>],
		["a reopened one", { resume: followUp }, { FAKE_LOAD_SESSION: "1" }],
	])("tells the agent and the record who sent the claimed message now, and that it was edited, in %s", async (_, extra, env) => {
		const origin = { kind: "thread", id: "t-9", name: "Helper" } as const;
		const at = new Date().toISOString();
		const waited = { since: at, edited: at };
		const q = harness([line(A, "alpha", { now: true, origin, nowBy: person, waited })]);

		const events = await run(q, { opensFromQueue: true, ...extra }, env);

		expect(textOf(q.prompts()[0])).toContain("[From Helper, another thread, not the user. The user edited it and sent it now]\nalpha");
		expect(operator(events).map((e) => [e.nowBy, e.waited])).toEqual([[person, waited]]);
	}, 30_000);

	it("names the claimed message on the retry of its turn", async () => {
		const q = harness([line(A, "alpha")]);

		const events = await run(q, { opensFromQueue: true }, {}, "retry-once");

		expect(events.flatMap((e) => (e.kind === "provider_retry" ? [[e.phase, e.messageId]] : []))).toEqual([
			["waiting", A],
			["succeeded", A],
		]);
	}, 30_000);

	it("sends another thread's slash text as that thread's message, never as a command", async () => {
		const origin = { kind: "thread", id: "t-9", name: "Helper" } as const;
		const q = harness([line(A, "/review the diff", { origin })]);

		await run(q, { opensFromQueue: true });

		expect(q.prompts()).toHaveLength(1);
		expect(textOf(q.prompts()[0])).toContain("/review the diff");
		expect(textOf(q.prompts()[0])).toContain("Helper");
	}, 30_000);

	it.each([
		{ name: "a first run", extra: {}, env: {} as Record<string, string> },
		{ name: "a follow-up", extra: { resume: followUp }, env: { FAKE_LOAD_SESSION: "1" } },
	])("completes without a prompt or a message when there is nothing to claim on $name", async ({ extra, env }) => {
		const q = harness([]);

		const events = await run(q, { opensFromQueue: true, ...extra }, env);

		expect(q.log).toEqual([["claim", null, 0]]);
		expect(q.prompts()).toEqual([]);
		expect(operator(events)).toEqual([]);
		expect(events.at(-1)?.kind).toBe("branch_done");
	}, 30_000);

	it("never claims when the session fails to open", async () => {
		const q = harness([line(A, "alpha")]);

		const events = await run(q, { opensFromQueue: true }, {}, "auth-required");

		expect(q.log).toEqual([]);
		expect(events.at(-1)?.kind).toBe("error");
	}, 30_000);
});

describe("how a turn ends", () => {
	it("says failed with the provider's failure and claims nothing more", async () => {
		const q = harness([line(A, "alpha"), line(B, "beta")]);

		const events = await run(q, { opensFromQueue: true }, {}, "limited");

		expect(q.log).toEqual([
			["claim", A, 0],
			["started", [A], 0],
			["ended", [A], 1],
		]);
		expect(q.ends[0]?.end).toMatchObject({ sent: true, outcome: "failed", failure: { mode: "usage_limit" } });
		expect(events.at(-1)?.kind).toBe("error");
	}, 30_000);

	it("says stopped when the run is aborted during the turn, and claims nothing more", async () => {
		const stop = new AbortController();
		const q = harness([line(A, "alpha"), line(B, "beta")]);

		const running = run(q, { opensFromQueue: true, signal: stop.signal }, { FAKE_WAIT_CANCEL: "1" }, "steerable");
		await vi.waitFor(() => expect(q.prompts()).toHaveLength(1), { timeout: 15_000, interval: 50 });
		stop.abort();
		const events = await running;

		expect(q.ends).toEqual([{ ids: [A], end: { sent: true, outcome: "stopped", kept: true } }]);
		expect(q.log.filter((c) => (c as unknown[])[0] === "claim")).toEqual([["claim", A, 0]]);
		expect(events.at(-1)).toMatchObject({ kind: "error", message: "investigation cancelled" });
	}, 30_000);

	it.each(["claude-code", "codex"] as const)("ends a stopped %s turn without saying the agent kept the message", async (harnessId) => {
		const stop = new AbortController();
		const q = harness([line(A, "alpha")]);

		const running = run(q, { harness: harnessId, opensFromQueue: true, signal: stop.signal }, { FAKE_WAIT_CANCEL: "1", FAKE_MODES: "read-only=Read only,plan=Plan,build=Build,default=Default" }, "steerable");
		await vi.waitFor(() => expect(q.prompts()).toHaveLength(1), { timeout: 15_000, interval: 50 });
		stop.abort();
		await running;

		expect(q.ends).toStrictEqual([{ ids: [A], end: { sent: true, outcome: "stopped" } }]);
	}, 30_000);

	it("stops only the running turn on an interrupt naming it, and claims the next", async () => {
		const q = harness([line(A, "alpha"), line(B, "beta")]);
		let interrupt: (turnId: number) => boolean = () => false;
		const answers: Record<string, boolean> = {};
		let poking: Promise<void> = Promise.resolve();
		const { started, claim } = q.port;
		q.port.onInterrupt = (stop) => {
			interrupt = stop;
			return () => {};
		};
		q.port.started = async (ids, turnId) => {
			await started(ids, turnId);
			if (ids[0] !== A) return;
			poking = (async () => {
				await vi.waitFor(() => expect(q.prompts()).toHaveLength(1), { timeout: 15_000, interval: 50 });
				answers.anotherTurn = interrupt(turnId + 1000);
				await wait(300);
				answers.endedByAnother = q.ends.length > 0;
				answers.thisTurn = interrupt(turnId);
			})();
		};
		q.port.claim = async () => {
			const first = q.starts[0];
			if (first !== undefined && answers.betweenTurns === undefined) answers.betweenTurns = interrupt(first);
			return claim();
		};

		const events = await run(q, { opensFromQueue: true }, { FAKE_WAIT_CANCEL: "1" }, "steerable");
		await poking;

		expect(answers).toEqual({ anotherTurn: false, endedByAnother: false, thisTurn: true, betweenTurns: false });
		expect(q.ends).toEqual([
			{ ids: [A], end: { sent: true, outcome: "stopped", kept: true } },
			{ ids: [B], end: { sent: true, outcome: "done" } },
		]);
		expect(events.at(-1)?.kind).toBe("branch_done");
	}, 40_000);
});

describe("a stopped OpenCode turn the agent may not have stored", () => {
	it("keeps a stopped message, and not a stopped slash command after it", async () => {
		const q = harness([line(A, "alpha"), line(B, "/review the diff")]);
		let interrupt: (turnId: number) => boolean = () => false;
		const stops: Promise<boolean>[] = [];
		const { started } = q.port;
		q.port.onInterrupt = (stop) => {
			interrupt = stop;
			return () => {};
		};
		q.port.started = async (ids, turnId) => {
			await started(ids, turnId);
			const own = ids[0] === A ? "alpha" : "/review the diff";
			stops.push(
				vi
					.waitFor(() => expect(q.prompts().map(textOf).some((p) => p.endsWith(own))).toBe(true), { timeout: 15_000, interval: 50 })
					.then(() => interrupt(turnId)),
			);
		};

		await run(q, { opensFromQueue: true }, {}, "silent");

		expect(await Promise.all(stops)).toEqual([true, true]);
		expect(q.ends).toStrictEqual([
			{ ids: [A], end: { sent: true, outcome: "stopped", kept: true } },
			{ ids: [B], end: { sent: true, outcome: "stopped" } },
		]);
	}, 60_000);

	it("says nothing of keeping when the program had to be killed", async () => {
		const stop = new AbortController();
		const q = harness([line(A, "alpha")]);

		const running = run(q, { opensFromQueue: true, signal: stop.signal, promptTimeoutMs: 40_000 }, {}, "deaf");
		await vi.waitFor(() => expect(q.prompts()).toHaveLength(1), { timeout: 15_000, interval: 50 });
		stop.abort();
		await running;

		expect(q.ends).toStrictEqual([{ ids: [A], end: { sent: true, outcome: "stopped" } }]);
	}, 60_000);
});

describe("a turn after a stopped one", () => {
	it.each([
		{ name: "a message", next: line(B, "beta"), ran: {} },
		{ name: "a quoted slash command", next: line(B, "/review the diff", { context: { addendum: "> quoted" } }), ran: { commandRan: true } },
	])("reports $name that ran to its end as sent and done", async ({ next, ran }) => {
		const q = harness([line(A, "alpha"), next]);
		let interrupt: (turnId: number) => boolean = () => false;
		let stopped: Promise<boolean> | undefined;
		const { started } = q.port;
		q.port.onInterrupt = (stop) => {
			interrupt = stop;
			return () => {};
		};
		q.port.started = async (ids, turnId) => {
			await started(ids, turnId);
			if (ids[0] !== A) return;
			stopped = vi
				.waitFor(() => expect(q.prompts()).toHaveLength(1), { timeout: 15_000, interval: 50 })
				.then(() => interrupt(turnId));
		};

		await run(q, { opensFromQueue: true }, { FAKE_WAIT_CANCEL: "1" }, "steerable");

		expect(await stopped).toBe(true);
		expect(q.ends).toEqual([
			{ ids: [A], end: { sent: true, outcome: "stopped", kept: true } },
			{ ids: [B], end: { sent: true, outcome: "done", ...ran } },
		]);
		// A quote can't ride on a command, so it goes in a prompt of its own before it.
		const told = q.prompts().slice(1).map(textOf);
		expect(told.at(-1)).toBe(next.text);
		expect(told.slice(0, -1).map((text) => text.includes("> quoted"))).toEqual(next.context ? [true] : []);
	}, 40_000);
});

describe("a message that never went out", () => {
	it("ends unsent, with no message written, when the agent's process is gone", async () => {
		const pidFile = join(tmp("pid"), "pid");
		const q = harness([line(A, "alpha")]);
		const { started } = q.port;
		q.port.started = async (ids, turnId) => {
			await started(ids, turnId);
			if (!ids.length) return;
			const pid = Number(readFileSync(pidFile, "utf8"));
			process.kill(pid, "SIGKILL");
			await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });
			await wait(300);
		};

		const events = await run(q, {}, { FAKE_PID_FILE: pidFile });

		expect(q.ends.map((e) => [e.ids, e.end.sent])).toEqual([[[A], false]]);
		expect(said(events)).toEqual([[null, "hello", true]]);
	}, 30_000);

	it("ends unsent, with no message written, when a file cannot be read", async () => {
		const gone = { id: "0b3c2f1e-1111-4222-8333-444455556666", name: "a.log", mimeType: "text/plain", size: 3, path: join(tmp("files"), "gone.log") };
		const q = harness([line(A, "alpha", { attachments: [gone] })]);

		const events = await run(q);

		expect(q.ends.map((e) => [e.ids, e.end.sent])).toEqual([[[A], false]]);
		expect(q.prompts()).toHaveLength(1);
		expect(said(events)).toEqual([[null, "hello", true]]);
	}, 30_000);

	it("ends unsent, with no message written, when the agent does not take images", async () => {
		const path = join(tmp("files"), "a.png");
		writeFileSync(path, Buffer.from("iVBORw0KGgo=", "base64"));
		const image = { id: "0b3c2f1e-1111-4222-8333-444455556666", name: "a.png", mimeType: "image/png", size: 8, path };
		const q = harness([line(A, "alpha", { attachments: [image] })]);

		const events = await run(q);

		expect(q.ends.map((e) => [e.ids, e.end.sent])).toEqual([[[A], false]]);
		expect(q.prompts()).toHaveLength(1);
		expect(said(events)).toEqual([[null, "hello", true]]);
	}, 30_000);

	it("ends a slash command unsent, with no message written, when its lead turn fails", async () => {
		const q = harness([line(A, "/review the diff", { context: { addendum: "> quoted" } })]);

		const events = await run(
			q,
			{ opensFromQueue: true },
			{ FAKE_PROMPT_ERROR: JSON.stringify({ code: -32603, message: "The lead failed" }) },
		);

		expect(q.ends.map((e) => [e.ids, e.end.sent])).toEqual([[[A], false]]);
		expect(q.prompts()).toHaveLength(1);
		expect(operator(events)).toEqual([]);
	}, 30_000);
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a run records when Stop or an error lands before a message was sent or an ask answered. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESTART_NOTE } from "./handoff.js";
import { createSteerChannel, runInvestigation } from "./investigate.js";

type Options = Parameters<typeof runInvestigation>[0];

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "fake-acp-harness.mjs");
const LINE_ID = "22222222-2222-4222-8222-222222222222";
const COMMAND_ID = "33333333-3333-4333-8333-333333333333";

const dirs: string[] = [];
const tmp = (name: string) => {
	const dir = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function run(mode: string, extra: Partial<Options>, env: Record<string, string> = {}) {
	const runDir = tmp("run");
	const events: CanonicalEvent[] = [];
	for await (const event of runInvestigation({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { mode: "service-check", check: { by: "person" } },
		harness: "opencode",
		descriptor: {
			binary: process.execPath,
			acpArgs: () => [FAKE],
			acpEnv: ({ configDir }: { configDir: string }) => ({ FAKE_MARKER: configDir }),
			configFiles: () => ({ "marker.json": "{}" }),
		},
		cwd: tmp("clone"),
		runDir,
		env: { ...process.env, FAKE_MODES: "build=Build", FAKE_ACP_MODE: mode, ...env },
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
		kind: "chat",
		brief: "hello",
		...extra,
	}))
		events.push(event);
	const prompts = readFileSync(join(runDir, "transcript.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as { d: string; m: string })
		.filter((l) => l.d === "out" && l.m.includes('"session/prompt"'))
		.map((l) => l.m);
	return { events, prompts };
}

const messages = (events: CanonicalEvent[]) =>
	events.flatMap((e) =>
		e.kind === "operator_message" ? [{ text: e.text, id: e.messageId, delivered: e.delivered }] : [],
	);

describe("a message whose turn never went out", () => {
	it("a queued line reads not delivered when Stop lands in its turn's start snapshot", async () => {
		const stop = new AbortController();
		const steer = createSteerChannel();
		let starts = 0;
		const { events, prompts } = await run("resume", {
			signal: stop.signal,
			steer: steer.port,
			onTurn: async (phase) => {
				if (phase !== "start") return;
				starts++;
				if (starts === 1) steer.send({ text: "second message", origin: { kind: "person" } }, "queue", undefined, LINE_ID);
				else stop.abort();
			},
		});
		expect(prompts).toHaveLength(1);
		expect(messages(events)).toEqual([
			{ text: "hello", id: undefined, delivered: true },
			{ text: "second message", id: LINE_ID, delivered: false },
		]);
		expect(events.at(-1)).toMatchObject({ kind: "error", message: "investigation cancelled" });
	}, 30_000);

	it("a queued line reads delivered once, with its receipt, when its turn went out", async () => {
		const steer = createSteerChannel();
		let sent = false;
		const { events, prompts } = await run("resume", {
			steer: steer.port,
			onTurn: async (phase) => {
				if (phase !== "start" || sent) return;
				sent = true;
				steer.send({ text: "second message", origin: { kind: "person" } }, "queue", undefined, LINE_ID);
			},
		});
		expect(prompts).toHaveLength(2);
		expect(messages(events)).toEqual([
			{ text: "hello", id: undefined, delivered: true },
			{ text: "second message", id: LINE_ID, delivered: true },
		]);
		expect(events.flatMap((e) => (e.kind === "message_received" ? [e.messageIds] : []))).toEqual([[LINE_ID]]);
	}, 30_000);

	it.each([
		["a follow-up", "carry on"],
		["a follow-up command", "/review the diff"],
	])("%s reads not delivered when Stop lands in its turn's start snapshot", async (_name, text) => {
		const stop = new AbortController();
		const { events, prompts } = await run(
			"resume",
			{
				signal: stop.signal,
				resume: { sessionId: "ses_old", heads: [], text, mode: "queue", messageId: COMMAND_ID },
				onTurn: async (phase) => {
					if (phase === "start") stop.abort();
				},
			},
			{ FAKE_LOAD_SESSION: "1" },
		);
		expect(prompts).toEqual([]);
		expect(messages(events)).toEqual([{ text, id: COMMAND_ID, delivered: false }]);
	}, 30_000);
});

describe("a resumed command that needs a lead turn first", () => {
	const resume = { sessionId: "ses_old", heads: [], text: "/review the diff", mode: "queue", messageId: COMMAND_ID, afterRestart: true } satisfies Options["resume"];

	it("is recorded after the lead turn, in sequence order too", async () => {
		const { events, prompts } = await run("resume", { resume }, { FAKE_LOAD_SESSION: "1" });
		expect(prompts).toHaveLength(2);
		expect(messages(events)).toEqual([{ text: "/review the diff", id: COMMAND_ID, delivered: true }]);
		const row = events.findIndex((e) => e.kind === "operator_message");
		const seqs = events.map((e) => e.seq);
		const leadAnswer = events.findIndex((e) => e.kind === "agent_step");
		expect(leadAnswer).toBeGreaterThan(-1);
		expect(row).toBeGreaterThan(leadAnswer);
		expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
	}, 30_000);

	it("is recorded not delivered after a lead turn that failed, in sequence order too", async () => {
		const { events, prompts } = await run(
			"resume",
			{ resume },
			{ FAKE_LOAD_SESSION: "1", FAKE_PROMPT_ERROR: JSON.stringify({ code: -32603, message: "The lead failed" }) },
		);
		expect(prompts).toHaveLength(1);
		expect(messages(events)).toEqual([{ text: "/review the diff", id: COMMAND_ID, delivered: false }]);
		const seqs = events.map((e) => e.seq);
		expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
	}, 30_000);
});

it("a retry of a resumed command's lead turn names the command", async () => {
	const { events, prompts } = await run(
		"resume",
		{
			sleep: async () => {},
			resume: { sessionId: "ses_old", heads: [], text: "/review the diff", mode: "queue", messageId: COMMAND_ID, afterRestart: true },
		},
		{ FAKE_LOAD_SESSION: "1", FAKE_RATE_LIMIT_ON: RESTART_NOTE },
	);
	expect(prompts).toHaveLength(3);
	expect(events.flatMap((e) => (e.kind === "provider_retry" ? [{ phase: e.phase, id: e.messageId }] : []))).toEqual([
		{ phase: "waiting", id: COMMAND_ID },
		{ phase: "succeeded", id: COMMAND_ID },
	]);
}, 30_000);

it.each([
	["the note before its first command", RESTART_NOTE, true, ["/review the diff", "read the rates"]],
	["a piece before its last", '[From the schedule "job 0"', false, ["check the logs", "/review the diff", "read the rates"]],
])("a retry of a batch's turn on %s names the batch", async (_name, limitedOn, afterRestart, texts) => {
	const { events } = await run(
		"resume",
		{
			sleep: async () => {},
			resume: {
				sessionId: "ses_old",
				heads: [],
				text: texts.join("\n\n"),
				parts: texts.map((text, i) => ({ origin: { kind: "schedule", id: `c${i}`, name: `job ${i}` }, text })),
				mode: "queue",
				messageId: COMMAND_ID,
				afterRestart,
			},
		},
		{ FAKE_LOAD_SESSION: "1", FAKE_RATE_LIMIT_ON: limitedOn },
	);
	expect(messages(events).map((m) => [m.text, m.delivered])).toEqual(texts.map((text) => [text, true]));
	expect(events.flatMap((e) => (e.kind === "provider_retry" ? [{ phase: e.phase, id: e.messageId }] : []))).toEqual([
		{ phase: "waiting", id: COMMAND_ID },
		{ phase: "succeeded", id: COMMAND_ID },
	]);
}, 30_000);

it("a retry of a queued message's turn names that message, not the follow-up before it", async () => {
	const steer = createSteerChannel();
	let queued = false;
	const { events, prompts } = await run(
		"resume",
		{
			steer: steer.port,
			sleep: async () => {},
			resume: { sessionId: "ses_old", heads: [], text: "carry on", mode: "queue", messageId: COMMAND_ID },
			onTurn: async (phase) => {
				if (phase !== "start" || queued) return;
				queued = true;
				steer.send({ text: "second message", origin: { kind: "person" } }, "queue", undefined, LINE_ID);
			},
		},
		{ FAKE_LOAD_SESSION: "1", FAKE_RATE_LIMIT_ON: "second message" },
	);
	expect(prompts).toHaveLength(3);
	expect(
		events.flatMap((e) => (e.kind === "provider_retry" ? [{ phase: e.phase, id: e.messageId }] : [])),
	).toEqual([
		{ phase: "waiting", id: LINE_ID },
		{ phase: "succeeded", id: LINE_ID },
	]);
}, 30_000);

describe("Stop while the agent starts", () => {
	it.each([
		["session/new", "ok", { FAKE_SESSION_DELAY_MS: "60000" }],
		["initialize", "hang", {}],
	])("ends the run cancelled at once when %s never answers", async (method, mode, env) => {
		const stop = new AbortController();
		const record = join(tmp("methods"), "methods.jsonl");
		const running = run(mode, { signal: stop.signal, initTimeoutMs: 20_000 }, { ...env, FAKE_RECORD_METHODS: record });
		const received = () =>
			existsSync(record)
				? readFileSync(record, "utf8")
						.trim()
						.split("\n")
						.map((l) => (JSON.parse(l) as { method: string }).method)
				: [];
		await vi.waitFor(() => expect(received().at(-1)).toBe(method), { timeout: 15_000, interval: 50 });
		const stoppedAt = Date.now();
		stop.abort();
		const { events } = await running;
		expect(received().at(-1)).toBe(method);
		// Closing the agent may take its own exit grace; the 20 s init timeout must not be waited out.
		expect(Date.now() - stoppedAt).toBeLessThan(12_000);
		expect(events.at(-1)).toMatchObject({ kind: "error", message: "investigation cancelled" });
		expect(messages(events)).toEqual([{ text: "hello", id: undefined, delivered: false }]);
	}, 40_000);
});

it("a question open when the agent dies is closed as stopped, before the error", async () => {
	const pidFile = join(tmp("pid"), "pid");
	const { events } = await run(
		"elicit",
		{
			elicit: (_id, _ask, ctx) => {
				process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
				return new Promise((resolve) =>
					ctx.signal.addEventListener("abort", () => resolve({ outcome: "stopped" })),
				);
			},
		},
		{ FAKE_PID_FILE: pidFile },
	);
	const opened = events.flatMap((e) => (e.kind === "ask_opened" ? [e.ask.askId] : []));
	expect(opened).toHaveLength(1);
	expect(events.flatMap((e) => (e.kind === "ask_closed" ? [{ askId: e.askId, outcome: e.outcome }] : []))).toEqual([
		{ askId: opened[0], outcome: "stopped" },
	]);
	expect(events.at(-1)?.kind).toBe("error");
}, 30_000);

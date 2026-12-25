// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message that enters a Claude Code or Codex turn while its agent works, over the fake agent. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FAKE_AGENT_PATH,
	installFakeAgent,
	releaseRun,
	setFakeCapability,
} from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { type MidTurnPort, type QueuePort, runInvestigation, type SteerLine } from "./investigate.js";

vi.setConfig({ testTimeout: 60_000 });

const A = "aaaaaaaa-1111-4222-8333-444455556666";
const B = "bbbbbbbb-1111-4222-8333-444455556666";
const person = { kind: "person" } as const;
const line = (id: string, text: string): SteerLine => ({ id, text, origin: person });
const KEY = "hold-the-turn";

const dirs: string[] = [];
const tmp = (name: string) => {
	const dir = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(dir);
	return dir;
};
const running: AbortController[] = [];
afterEach(async () => {
	for (const c of running.splice(0)) c.abort();
	await new Promise((r) => setTimeout(r, 200));
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A tool that runs until the script says it ended. */
const opens = (toolName: string, id = "t-1") => ({
	update: {
		sessionUpdate: "tool_call",
		toolCallId: id,
		title: toolName,
		kind: toolName === "Edit" ? "edit" : "execute",
		status: "in_progress",
		rawInput: { command: "sleep 30" },
		_meta: { claudeCode: { toolName } },
	},
});
const closes = (id = "t-1") => ({ update: { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" } });
const hold = { waitForRelease: true };
const read = { readSteered: true };
/** The usual turn: a tool runs until released, then the model's next request takes what was steered in. */
const working = (toolName = "Bash") => [opens(toolName), hold, read, closes(), { say: "Done." }];

type Step = Record<string, unknown>;
interface Setup {
	turn?: Step[];
	version?: string;
	steering?: boolean;
	caps?: string[];
	codex?: boolean;
}

function setup({ turn = working(), codex = false, version, steering = true, caps = [] }: Setup = {}) {
	const cli = codex ? "codex" : "claude";
	const state = tmp("state");
	const bin = tmp("bin");
	installFakeAgent(bin, { binaries: [cli], stateDir: state, version: version ?? (codex ? "0.172.0" : "2.1.329") });
	const script = join(tmp("script"), "session.json");
	writeFileSync(
		script,
		JSON.stringify({
			agent: codex ? { name: "codex-acp", version: "2.12.1" } : { name: "claude-agent-acp", version: "0.109.0" },
			...(codex ? { modes: { currentModeId: "read-only", availableModes: [{ id: "read-only", name: "Read-only" }] } } : {}),
			turns: [turn], followUp: [{ say: "Answered." }] }),
	);
	mkdirSync(join(state, "caps"), { recursive: true });
	if (steering) setFakeCapability("steering", true, state);
	for (const cap of caps) setFakeCapability(cap, true, state);

	const jsonl = (file: string) => {
		const path = join(state, file);
		if (!existsSync(path)) return [];
		return readFileSync(path, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { at: number; prompt: { text?: string }[]; meta?: unknown; sessionId: string });
	};
	const textOf = (w: { prompt: { text?: string }[] }) => w.prompt.map((p) => p.text ?? "").join("");

	const lines: SteerLine[] = [];
	const calls: unknown[][] = [];
	let asked = () => {};
	const midTurn: MidTurnPort = {
		onAsked: (f) => {
			asked = f;
			return () => {};
		},
		waits: () => lines.length > 0,
		ownTurn: () => {},
		claim: async () => {
			const next = lines.shift() ?? null;
			if (next) calls.push(["claim", next.id]);
			return next;
		},
		read: (id) => void calls.push(["read", id]),
		wentOn: (id) => void calls.push(["wentOn", id]),
		unused: async (id) => {
			calls.push(["unused", id]);
			const back = sent.find((l) => l.id === id);
			if (back) lines.unshift(back);
		},
	};
	const sent: SteerLine[] = [];
	const ended: string[][] = [];
	const queue: QueuePort = {
		claim: async () => lines.shift() ?? null,
		started: async () => {},
		ended: async (ids) => {
			if (ids.length) ended.push(ids);
		},
		onInterrupt: () => () => {},
		midTurn,
	};

	const events: CanonicalEvent[] = [];
	const abort = new AbortController();
	running.push(abort);
	let over = false;
	const done = (async () => {
		for await (const event of runInvestigation({
			runId: "11111111-1111-4111-8111-111111111111",
			context: { mode: "service-check", check: { by: "person" } },
			harness: codex ? "codex" : "claude-code",
			binaryPath: join(bin, process.platform === "win32" ? `${cli}.cmd` : cli),
			descriptor: {
				binary: process.execPath,
				companionBinary: cli,
				acpArgs: () => [FAKE_AGENT_PATH, "--as", codex ? "codex-acp" : "claude-agent-acp", "--session", script, "--state-dir", state],
				acpEnv: () => ({}),
				configFiles: () => ({}),
			},
			cwd: tmp("clone"),
			runDir: tmp("run"),
			env: { ...process.env },
			signal: abort.signal,
			initTimeoutMs: 20_000,
			promptTimeoutMs: 30_000,
			kind: "chat",
			brief: `hello ${KEY}`,
			queue,
		}))
			events.push(event);
		over = true;
	})();

	/** Puts lines in the queue and says they are to go in now. */
	const press = (...next: SteerLine[]) => {
		sent.push(...next);
		lines.push(...next);
		asked();
	};
	const until = (what: () => boolean, label: string) =>
		vi.waitFor(() => expect(what(), label).toBe(true), { timeout: 20_000, interval: 50 });
	const toolRuns = () => until(() => events.some((e) => e.kind === "agent_step" && !!e.toolCalls?.length), "the tool to run");
	const steers = () => jsonl("steers.jsonl");
	const prompts = () => jsonl("prompts.jsonl").map(textOf);
	/** The operator messages the conversation holds, after the one that opened the run. */
	const rows = () =>
		events.flatMap((e) => (e.kind === "operator_message" && e.messageId ? [[e.messageId, e.text, e.delivered]] : []));
	return {
		lines,
		calls,
		ended,
		events,
		done,
		press,
		until,
		toolRuns,
		steers,
		textOf,
		prompts,
		rows,
		abort,
		isOver: () => over,
		release: () => releaseRun(KEY, state),
	};
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Long enough for the quiet the agent must keep, and the hand-over after it. */
const SETTLED = 2_000;

describe("a message pressed while Claude's command runs", () => {
	it("goes into that turn under its heading, and is shown once, after the command it arrived during", async () => {
		const r = setup();
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		expect(r.rows()).toEqual([]);
		r.release();
		await r.done;

		expect(r.textOf(r.steers()[0])).toBe("[From the user. Sent while you work]\nalpha");
		expect(r.steers()[0].meta).toEqual({ steering: { idleBehavior: "promptRequired" } });
		expect(r.calls).toEqual([["claim", A], ["read", A]]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
		expect(r.prompts()).toHaveLength(1);
		expect(r.ended).toEqual([[A]]);
		const kinds = r.events.map((e) => (e.kind === "operator_message" && e.messageId ? "message" : e.kind));
		expect(kinds.indexOf("message")).toBeGreaterThan(kinds.indexOf("agent_step"));
	});

	it.each(["Agent", "Task", "WebFetch", "WebSearch", "mcp__tracker__search"])("goes in while %s runs", async (tool) => {
		const r = setup({ turn: working(tool) });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		r.release();
		await r.done;

		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it.each(["Edit", "Write", "Read"])("waits while %s runs, and starts the next turn", async (tool) => {
		const r = setup({ turn: working(tool) });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await wait(SETTLED);
		expect([r.steers(), r.calls]).toEqual([[], []]);
		r.release();
		await r.done;

		expect(r.steers()).toEqual([]);
		expect(r.prompts()).toEqual([expect.stringContaining("hello"), "alpha"]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it("waits while an edit runs beside the command", async () => {
		const r = setup({ turn: [opens("Bash"), opens("Edit", "t-2"), hold, closes("t-2"), closes(), { say: "Done." }] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect(r.steers()).toEqual([]);
		r.release();
		await r.done;
	});

	it("waits while Claude is still writing, and goes once it has been quiet", async () => {
		const talk = Array.from({ length: 12 }, (_, i) => [{ delayMs: 200 }, { say: `word ${i} ` }]).flat();
		const r = setup({ turn: [opens("Bash"), ...talk, hold, read, closes(), { say: "Done." }] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		const started = Date.now();
		await r.until(() => r.steers().length === 1, "the steer");

		// Twelve words 200 ms apart, then the half second of quiet.
		expect(r.steers()[0].at - started).toBeGreaterThan(2_400);
		r.release();
		await r.done;
	});

	it("waits when no command runs", async () => {
		const r = setup({ turn: [{ say: "Reading." }, hold, { say: "Done." }] });
		await r.until(() => r.prompts().length === 1, "the turn");
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.calls]).toEqual([[], []]);
		r.release();
		await r.done;
		expect(r.prompts()).toEqual([expect.stringContaining("hello"), "alpha"]);
	});

	it.each([
		["a CLI older than 2.1.287", { version: "2.1.286" }],
		["an agent that takes no steering", { steering: false }],
	] as const)("is not handed to %s", async (_name, how) => {
		const r = setup(how);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.calls]).toEqual([[], []]);
		r.release();
		await r.done;
		expect(r.prompts()).toEqual([expect.stringContaining("hello"), "alpha"]);
	});

	it("goes in with two pressed, one at a time in the order pressed", async () => {
		const r = setup();
		await r.toolRuns();
		r.press(line(A, "alpha"), line(B, "beta"));
		await r.until(() => r.steers().length === 2, "both steers");
		r.release();
		await r.done;

		expect(r.steers().map((s) => r.textOf(s).split("\n").at(-1))).toEqual(["alpha", "beta"]);
		expect(r.calls).toEqual([["claim", A], ["claim", B], ["read", A], ["read", B]]);
		expect(r.rows()).toEqual([[A, "alpha", true], [B, "beta", true]]);
		expect(r.prompts()).toHaveLength(1);
	});

	it("waits again when Claude drops it unread, and is sent once, as the next turn", async () => {
		const r = setup();
		await r.toolRuns();
		r.press(line(A, "PL-UNUSED alpha"));
		await r.until(() => r.steers().length >= 1, "the steer");
		// Given back, it would go in again while the command still runs: press no more and let it end.
		r.release();
		await r.done;

		expect(r.calls.slice(0, 2)).toEqual([["claim", A], ["unused", A]]);
		expect(r.calls.filter((c) => c[0] === "read")).toEqual([]);
		expect(r.prompts().slice(1)).toEqual(["PL-UNUSED alpha"]);
		expect(r.rows()).toEqual([[A, "PL-UNUSED alpha", true]]);
	});

	it("is given back as soon as Claude drops it, while the turn still runs", async () => {
		const r = setup();
		await r.toolRuns();
		r.press(line(A, "PL-UNUSED alpha"));
		await r.until(() => r.calls.some((c) => c[0] === "unused"), "it to be given back");

		expect(r.calls.slice(0, 2)).toEqual([["claim", A], ["unused", A]]);
		expect([r.isOver(), r.prompts().length]).toEqual([false, 1]);
		r.release();
		await r.done;
	});

	it("waits again when no turn took it", async () => {
		const r = setup({ caps: ["steerNoTurn"] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.calls.some((c) => c[0] === "unused"), "it to be given back");
		r.release();
		await r.done;

		expect(r.calls.filter((c) => c[0] === "read")).toEqual([]);
		expect(r.prompts().slice(1)).toEqual(["alpha"]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it("is recorded once and not sent again when the turn ends with no word on it", async () => {
		const r = setup();
		await r.toolRuns();
		r.press(line(A, "PL-NOWORD alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A]]);
		expect(r.rows()).toEqual([[A, "PL-NOWORD alpha", true]]);
		expect(r.ended).toEqual([[A]]);
		expect(r.prompts()).toHaveLength(1);
	});
});

describe("a command a message moved to the background", () => {
	const moved = (after: Step[]) => [
		opens("Bash"),
		hold,
		read,
		{ sdk: { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg-1", ambient: false }] } },
		closes(),
		{ say: "Noted, it goes on." },
		{ background: after },
	];
	const ended = { sdk: { type: "system", subtype: "background_tasks_changed", tasks: [] } };
	const said = (events: CanonicalEvent[]) =>
		events.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("|");

	it("keeps the session open after the turn, records what Claude says of it, and closes about 10 s after it ends", async () => {
		const r = setup({ turn: moved([{ delayMs: 3_000 }, { say: "The build finished." }, ended]) });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		const released = Date.now();
		r.release();
		await r.done;

		expect(said(r.events)).toContain("The build finished.");
		// The command ends 3 s after the turn, and the session stays 10 s more.
		expect(Date.now() - released).toBeGreaterThan(12_500);
		expect(Date.now() - released).toBeLessThan(20_000);
	});

	it("takes a message sent meanwhile as a turn of the same session", async () => {
		const r = setup({ turn: moved([{ delayMs: 6_000 }, ended]) });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		r.release();
		await r.until(() => said(r.events).includes("Noted, it goes on."), "the turn to end");
		await wait(1_000);
		r.press(line(B, "beta"));
		await r.until(() => r.prompts().length === 2, "the next turn");

		expect(r.prompts()[1]).toBe("beta");
		expect(r.isOver()).toBe(false);
		await r.done;
	});

	it("is ended by Stop, which ends the run", async () => {
		const r = setup({ turn: moved([{ delayMs: 60_000 }, ended]) });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		r.release();
		await r.until(() => said(r.events).includes("Noted, it goes on."), "the turn to end");
		await wait(1_000);
		expect(r.isOver()).toBe(false);

		r.abort.abort();

		await r.until(r.isOver, "the run to end");
	});
});

/** A tool as Codex's adapter reports one: no tool name anywhere. */
const codexTool = (kind = "execute", id = "t-1") => ({
	update: { sessionUpdate: "tool_call", toolCallId: id, title: "run", kind, status: "in_progress", rawInput: { command: "sleep 30" } },
});
/** A model request finished. */
const used = { update: { sessionUpdate: "usage_update", used: 1200, size: 200_000 } };
const thought = { update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Weighing it." } } };
/** A pause long enough for what was just said to be read before what follows. */
const beat = { delayMs: 300 };

describe("a message pressed while Codex works", () => {
	const codex = (turn: Step[], more: Setup = {}) => setup({ codex: true, turn, ...more });
	/** Runs the tool, presses alpha, waits for the hand-over, then plays the rest of the turn. */
	async function handed(after: Step[], text = "alpha") {
		const r = codex([codexTool(), hold, ...after]);
		await r.toolRuns();
		r.press(line(A, text));
		await r.until(() => r.steers().length === 1, "the steer");
		await wait(300);
		return r;
	}
	/** The recorded messages, with what says how each entered. */
	const recorded = (events: CanonicalEvent[]) =>
		events.flatMap((e) => (e.kind === "operator_message" && e.messageId ? [[e.messageId, e.midTurn, e.wentOn]] : []));
	const gone = [used, { say: "Right, alpha." }, closes(), { say: "Done." }];

	it.each(["execute", "edit", "read", "other"])("goes in while a tool of kind %s runs", async (kind) => {
		const r = codex([codexTool(kind), hold, closes(), { say: "Done." }]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		r.release();
		await r.done;

		expect(r.textOf(r.steers()[0])).toBe("[From the user. Sent while you work]\nalpha");
	});

	it.each(["0.171.9", "0.100.0"])("is not handed to Codex %s", async (version) => {
		const r = codex([codexTool(), hold, closes(), { say: "Done." }], { version });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.calls]).toEqual([[], []]);
		r.release();
		await r.done;
		expect(r.prompts()).toEqual([expect.stringContaining("hello"), "alpha"]);
	});

	it("waits when no tool runs", async () => {
		const r = codex([{ say: "Reading." }, hold, { say: "Done." }]);
		await r.until(() => r.prompts().length === 1, "the turn");
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.calls]).toEqual([[], []]);
		r.release();
		await r.done;
	});

	it("waits while Codex writes beside its tool, and goes once it has been quiet", async () => {
		const talk = Array.from({ length: 12 }, (_, i) => [{ delayMs: 200 }, { say: `word ${i} ` }]).flat();
		const r = codex([codexTool(), ...talk, hold, closes(), { say: "Done." }]);
		await r.toolRuns();
		const started = Date.now();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");

		expect(r.steers()[0].at - started).toBeGreaterThan(2_400);
		r.release();
		await r.done;
	});

	it.each<[string, Step]>([
		["new words", { say: "Right, alpha." }],
		["a thought", thought],
		["a new tool call", codexTool("execute", "t-2")],
	])("went on at %s after a finished model request, and is shown once, there", async (_what, sign) => {
		const r = await handed([used, sign, beat, closes(), { say: "Done." }]);
		expect([r.calls, r.rows()]).toEqual([[["claim", A]], []]);
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A], ["wentOn", A]]);
		expect(recorded(r.events)).toEqual([[A, true, true]]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
		expect(r.prompts()).toHaveLength(1);
		const kinds = r.events.map((e) => (e.kind === "operator_message" && e.messageId ? "message" : e.kind));
		expect(kinds.indexOf("message")).toBeGreaterThan(kinds.indexOf("agent_step"));
	});

	it.each<[string, Step[]]>([
		["the end of the tool that ran, a request having finished", [used, closes()]],
		["new words with no finished request before them", [{ say: "Still on it." }, beat, closes()]],
		["a finished request with nothing new after it", [used]],
	])("has not gone on at %s", async (_what, after) => {
		const r = await handed(after);
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A]]);
		expect(recorded(r.events)).toEqual([[A, true, undefined]]);
		expect(r.prompts()).toHaveLength(1);
	});

	it("takes a request that finished before the message as no sign", async () => {
		const r = codex([codexTool(), used, hold, { say: "Still on it." }, beat, closes()]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		await wait(300);
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A]]);
		expect(recorded(r.events)).toEqual([[A, true, undefined]]);
	});

	it("waits again when the turn is stopped before any finished request", async () => {
		const r = await handed([{ say: "never" }]);
		r.abort.abort();
		await r.done;

		expect(r.calls).toEqual([["claim", A], ["unused", A]]);
		expect(recorded(r.events)).toEqual([]);
		expect(r.lines.map((l) => l.id)).toEqual([A]);
	});

	it("is recorded as not gone on, never given back, when stopped after a request finished", async () => {
		const r = codex([codexTool(), hold, closes()]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		await wait(300);
		r.abort.abort();
		await r.done;
		expect(r.calls).toContainEqual(["unused", A]);

		const q = codex([codexTool(), hold, used, { delayMs: 30_000 }, { say: "never" }]);
		await q.toolRuns();
		q.press(line(B, "beta"));
		await q.until(() => q.steers().length === 1, "the steer");
		await wait(300);
		q.release();
		await wait(1_000);
		q.abort.abort();
		await q.done;

		expect(q.calls).toEqual([["claim", B]]);
		expect(recorded(q.events)).toEqual([[B, true, undefined]]);
	});

	it.each<[string, Step]>([
		["ends", { say: "" }],
		["breaks off", { exit: 1 }],
	])("is recorded as not gone on when the turn %s before any sign", async (_how, last) => {
		const r = await handed([last]);
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A]]);
		expect(recorded(r.events)).toEqual([[A, true, undefined]]);
		expect(r.prompts().filter((p) => p.endsWith("alpha"))).toEqual([]);
	});

	it("waits again when its turn was over, and is sent once, as the next turn", async () => {
		const r = codex([codexTool(), hold, closes(), { say: "Done." }], { caps: ["steerNoTurn"] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.calls.some((c) => c[0] === "unused"), "it to be given back");
		r.release();
		await r.done;

		expect(r.prompts().slice(1)).toEqual(["alpha"]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it("takes two pressed, in the order pressed, each shown once", async () => {
		const r = codex([codexTool(), hold, ...gone]);
		await r.toolRuns();
		r.press(line(A, "alpha"), line(B, "beta"));
		await r.until(() => r.steers().length === 2, "both steers");
		await wait(300);
		r.release();
		await r.done;

		expect(r.steers().map((s) => r.textOf(s).split("\n").at(-1))).toEqual(["alpha", "beta"]);
		expect(r.calls).toEqual([["claim", A], ["claim", B], ["wentOn", A], ["wentOn", B]]);
		expect(recorded(r.events)).toEqual([[A, true, true], [B, true, true]]);
		expect(r.prompts()).toHaveLength(1);
	});
});

describe("a finished model request on Claude Code", () => {
	it("tells nothing: new words after it are no sign the message was taken", async () => {
		const r = setup({ turn: [opens("Bash"), hold, used, { say: "Still on it." }, beat, closes()] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => r.steers().length === 1, "the steer");
		await wait(300);
		r.release();
		await r.done;

		expect(r.calls).toEqual([["claim", A]]);
		expect(r.events.flatMap((e) => (e.kind === "operator_message" && e.messageId ? [e.wentOn] : []))).toEqual([undefined]);
	});
});

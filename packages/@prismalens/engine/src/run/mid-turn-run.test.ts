// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message that enters a Claude Code, Codex or OpenCode turn while its agent works, over the fake agent. */
import { randomUUID } from "node:crypto";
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
	opencode?: boolean;
	/** The agent says at `initialize` that it takes images. */
	images?: boolean;
	/** What the agent does with a second prompt after it answered the first. */
	late?: Step[];
}

function setup({ turn = working(), codex = false, version, steering, caps = [], opencode = false, late, images = false }: Setup = {}) {
	const cli = opencode ? "opencode" : codex ? "codex" : "claude";
	const acp = codex ? "codex-acp" : "claude-agent-acp";
	const state = tmp("state");
	const bin = tmp("bin");
	const script = join(tmp("script"), "session.json");
	writeFileSync(
		script,
		JSON.stringify({
			agent: opencode
				? { name: "opencode", version: version ?? "1.19.6" }
				: codex
					? { name: "codex-acp", version: "2.12.1" }
					: { name: "claude-agent-acp", version: "0.109.0" },
			...(opencode ? { messageIds: true, ...(late ? { late } : {}) } : {}),
			...(codex ? { modes: { currentModeId: "read-only", availableModes: [{ id: "read-only", name: "Read-only" }] } } : {}),
			turns: [turn], followUp: [{ say: "Answered." }] }),
	);
	// OpenCode is its own ACP server, so its command carries the script; the others name it in `acpArgs`.
	const installed = version ?? (opencode ? "1.19.6" : codex ? "0.172.0" : "2.1.329");
	installFakeAgent(bin, { binaries: [cli], stateDir: state, version: installed, ...(opencode ? { session: script } : {}) });
	mkdirSync(join(state, "caps"), { recursive: true });
	if (images) setFakeCapability("images", true, state);
	// OpenCode 1.x, the shipped one, offers no steering.
	if (steering ?? !opencode) setFakeCapability("steering", true, state);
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
	const takes: unknown[] = [];
	const midTurn: MidTurnPort = {
		onAsked: (f, what) => {
			takes.push(what);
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
	const ends: unknown[] = [];
	const queue: QueuePort = {
		claim: async () => lines.shift() ?? null,
		started: async () => {},
		ended: async (ids, end) => {
			ends.push(end);
			if (ids.length) ended.push(ids);
		},
		onInterrupt: () => () => {},
		midTurn,
	};

	const events: CanonicalEvent[] = [];
	let stopTurn: (turnId: number) => boolean = () => false;
	queue.onInterrupt = (f) => {
		stopTurn = f;
		return () => {};
	};
	let turnId = 0;
	const abort = new AbortController();
	running.push(abort);
	let over = false;
	const done = (async () => {
		for await (const event of runInvestigation({
			runId: "11111111-1111-4111-8111-111111111111",
			context: { mode: "service-check", check: { by: "person" } },
			harness: opencode ? "opencode" : codex ? "codex" : "claude-code",
			binaryPath: join(bin, process.platform === "win32" ? `${cli}.cmd` : cli),
			descriptor: {
				binary: process.execPath,
				...(opencode ? {} : { companionBinary: cli }),
				acpArgs: () => (opencode ? [] : [FAKE_AGENT_PATH, "--as", acp, "--session", script, "--state-dir", state]),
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
			onTurn: async (phase, id) => {
				if (phase === "start") turnId = id;
			},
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
		takes,
		/** The blocks of each message handed to the running turn. */
		handed: () => (jsonl("steers.jsonl").length ? jsonl("steers.jsonl") : jsonl("prompts.jsonl").slice(1)).map((w) => w.prompt as Record<string, unknown>[]),
		ended,
		ends,
		cancels: () => jsonl("cancels.jsonl").length,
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
		/** The operator's Stop: the turn ends, the agent stays. */
		stop: () => stopTurn(turnId),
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

/** A thought or words from OpenCode, under the message they belong to. */
const words = (say: string, messageId: string) => ({ say, messageId });

describe.each([
	{ way: "a second prompt", cli: "1.19.6", steering: false },
	{ way: "steering", cli: "2.6.7", steering: true },
])("a message pressed while OpenCode works, by $way", ({ cli, steering }) => {
	const opencode = (turn: Step[], more: Setup = {}) => setup({ opencode: true, steering, version: cli, turn, ...more });
	type Run = ReturnType<typeof opencode>;
	/** The words that went in, however they went. */
	const wentIn = (r: Run) => (steering ? r.steers().map(r.textOf) : r.prompts().slice(1));
	/** Runs the tools, presses alpha, waits for the hand-over, then plays the rest of the turn. */
	async function handed(before: Step[], after: Step[]) {
		const r = opencode([...before, hold, ...after]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => wentIn(r).length === 1, "the hand-over");
		await wait(300);
		return r;
	}
	const running = [words("Running it.", "m-1"), codexTool()];
	const recorded = (events: CanonicalEvent[]) =>
		events.flatMap((e) => (e.kind === "operator_message" && e.messageId ? [[e.messageId, e.midTurn, e.wentOn]] : []));
	const wentOn = (r: Run) => r.calls.filter(([what]) => what === "wentOn");

	it.each(["execute", "edit", "read", "other"])("goes in while a tool of kind %s runs", async (kind) => {
		const r = opencode([codexTool(kind), hold, closes(), words("Done.", "m-2")]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => wentIn(r).length === 1, "the hand-over");
		r.release();
		await r.done;

		expect(wentIn(r)).toEqual(["[From the user. Sent while you work]\nalpha"]);
		expect(steering ? r.prompts().length : r.steers().length).toBe(steering ? 1 : 0);
	});

	it.each([
		["words", [closes(), words("Right, alpha.", "m-2")]],
		["a thought", [closes(), { think: "Weighing it.", messageId: "m-2" }]],
	])("has gone on at %s of a later step, and is shown once there", async (_what, after) => {
		const r = await handed(running, after);
		expect([wentOn(r), r.rows()]).toEqual([[], []]);
		r.release();
		await r.done;

		expect(wentOn(r)).toEqual([["wentOn", A]]);
		expect(recorded(r.events)).toEqual([[A, true, true]]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it.each([
		["words of the message it was writing before the hand-over", [closes(), words(" Still the same.", "m-1")]],
		["words while the tool still runs", [words("Beside it.", "m-2"), closes()]],
		["a tool call", [closes(), codexTool("execute", "t-2"), closes("t-2")]],
		["a usage update", [closes(), used]],
	])("has not gone on at %s", async (_what, after) => {
		const r = await handed(running, after);
		r.release();
		await r.done;

		expect(wentOn(r)).toEqual([]);
		expect(recorded(r.events)).toEqual([[A, true, undefined]]);
		expect(r.rows()).toEqual([[A, "alpha", true]]);
	});

	it("waits for every tool that ran at the hand-over", async () => {
		const r = opencode([codexTool(), codexTool("read", "t-2"), hold, closes(), words("One left.", "m-2"), { delayMs: 2500 }, closes("t-2"), words("Both over.", "m-3")]);
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await r.until(() => wentIn(r).length === 1, "the hand-over");
		r.release();
		// The second tool is still running for another 2.5 s.
		await wait(1200);
		expect(wentOn(r)).toEqual([]);
		await r.done;

		expect(wentOn(r)).toEqual([["wentOn", A]]);
	});

	it("waits when no tool runs", async () => {
		const r = opencode([words("Reading.", "m-1"), hold, words("Done.", "m-2")]);
		await r.until(() => r.prompts().length === 1, "the turn");
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.prompts().length, r.calls]).toEqual([[], 1, []]);
		r.release();
		await r.done;
	});

	it("takes two messages in the order pressed, each shown once", async () => {
		const r = opencode([codexTool(), hold, closes(), words("Both.", "m-2")]);
		await r.toolRuns();
		r.press(line(A, "alpha"), line(B, "beta"));
		await r.until(() => wentIn(r).length === 2, "both hand-overs");
		r.release();
		await r.done;

		expect(wentIn(r).map((t) => t.split("\n").at(-1))).toEqual(["alpha", "beta"]);
		expect(recorded(r.events)).toEqual([[A, true, true], [B, true, true]]);
	});

	it("is not given back or sent again when the turn is stopped before it went on", async () => {
		const r = await handed(running, [closes(), words("Never.", "m-2")]);
		expect(r.stop()).toBe(true);
		await r.done;

		expect(r.calls.filter(([what]) => what === "unused" || what === "wentOn")).toEqual([]);
		expect(recorded(r.events)).toEqual([[A, true, undefined]]);
		expect(wentIn(r).length).toBe(1);
	});

	it("does not go in once the turn was told to stop", async () => {
		// The stopped turn stays open for a while: the agent takes its time to answer the cancel.
		const r = opencode([codexTool(), { delayMs: 3000 }, closes(), words("Done.", "m-2")]);
		await r.toolRuns();
		await wait(800);
		expect(r.stop()).toBe(true);
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.steers(), r.calls.filter(([what]) => what !== "claim")]).toEqual([[], []]);
		expect(r.prompts().filter((p) => p.includes("Sent while you work"))).toEqual([]);
		// Its agent holds the clone until the run is over.
		r.abort.abort();
		await r.done;
	});
});

describe.each(["1.19.5", "1.3.0"])("a message pressed while OpenCode %s works", (version) => {
	it("waits for the turn to end", async () => {
		const r = setup({ opencode: true, version, turn: [codexTool(), hold, closes(), words("Done.", "m-2")] });
		await r.toolRuns();
		r.press(line(A, "alpha"));
		await wait(SETTLED);

		expect([r.prompts().length, r.calls]).toEqual([1, []]);
		r.release();
		await r.done;
		expect(r.prompts()).toEqual([expect.stringContaining("hello"), "alpha"]);
	});
});

describe("a second prompt OpenCode 1.x has not answered when the turn's own is", () => {
	const turn = [codexTool(), hold, closes(), words("First answered.", "m-2")];
	async function handed(late: Step[]) {
		const r = setup({ opencode: true, turn, late });
		await r.toolRuns();
		r.press(line(A, "alpha PL-LATE"));
		await r.until(() => r.prompts().length === 2, "the hand-over");
		return r;
	}

	it("keeps the turn open, and what the agent says meanwhile belongs to it", async () => {
		const r = await handed([{ delayMs: 3000 }, words("Late words.", "m-3")]);
		r.lines.push(line(B, "beta"));
		r.release();
		// The turn's own prompt is answered at once; the second only after the late words.
		await wait(1200);
		expect([r.prompts().length, r.ends]).toEqual([2, []]);
		await r.done;

		const at = (part: string) => r.events.findIndex((e) => JSON.stringify(e).includes(part));
		expect(at("Late words.")).toBeGreaterThan(at("First answered."));
		expect(r.prompts().slice(2)).toEqual(["beta"]);
		expect(r.cancels()).toBe(0);
	});

	it("is cancelled again when the turn was told to stop", async () => {
		const r = await handed([{ delayMs: 60_000, cancellable: true }]);
		const from = Date.now();
		expect(r.stop()).toBe(true);
		await r.done;

		expect(r.cancels()).toBe(2);
		expect(Date.now() - from).toBeLessThan(15_000);
	});
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** One file on disk, as a queued line carries it. */
function file(name: string, mimeType: string, bytes: Buffer | string, at?: number) {
	const path = join(tmp("file"), name);
	writeFileSync(path, bytes);
	return { id: randomUUID(), name, mimeType, size: Buffer.byteLength(bytes), path, ...(at === undefined ? {} : { at }) };
}
const three = () => [file("chart.png", "image/png", PNG), file("notes.txt", "text/plain", "pods: 3\n"), file("limits.pdf", "application/pdf", "%PDF-1.4 limits")];
/** A block with what differs from run to run left out. */
const block = (b: Record<string, unknown>) =>
	b.type === "text" ? { type: "text", text: b.text } : b.type === "image" ? { type: "image", data: b.data, mimeType: b.mimeType } : { type: b.type, name: b.name };
const image = { type: "image", data: PNG.toString("base64"), mimeType: "image/png" };

describe.each([
	{ agent: "Claude Code", more: {} as Setup },
	{ agent: "Codex", more: { codex: true } as Setup },
	{ agent: "OpenCode by a second prompt", more: { opencode: true } as Setup },
	{ agent: "OpenCode by steering", more: { opencode: true, steering: true, version: "2.6.7" } as Setup },
])("a message with files sent while $agent works", ({ more }) => {
	// Claude Code takes a message by the name of the tool that runs; the others by any.
	const turn = () => [more.codex || more.opencode ? codexTool() : opens("Bash"), hold, read, closes(), words("Done.", "m-2")];
	const withFiles = (id: string, text: string, attachments: ReturnType<typeof file>[]): SteerLine => ({ ...line(id, text), attachments });
	async function handed(sent: SteerLine[], extra: Setup = {}) {
		const r = setup({ turn: turn(), images: true, ...more, ...extra });
		await r.toolRuns();
		r.press(...sent);
		await r.until(() => r.handed().length === sent.length, "the hand-over");
		return r;
	}

	it("says it takes images when the agent does", async () => {
		const r = setup({ turn: turn(), images: true, ...more });
		await r.toolRuns();

		expect(r.takes.map((t) => (t as { images: boolean }).images)).toEqual([true]);
	});

	it("says it takes none when the agent doesn't", async () => {
		const r = setup({ turn: turn(), ...more });
		await r.toolRuns();

		expect(r.takes.map((t) => (t as { images: boolean }).images)).toEqual([false]);
	});

	it("goes into the running turn as one message: words, the text file's words, the picture, a link for the PDF", async () => {
		const r = await handed([withFiles(A, "alpha", three())]);
		r.release();
		await r.done;

		expect(r.handed()).toHaveLength(1);
		const [words, ...rest] = (r.handed()[0] as Record<string, unknown>[]).map(block);
		const text = (words as { text: string }).text;
		expect(text.startsWith("[From the user. Sent while you work]\nalpha\n\n<<<ATTACHMENT")).toBe(true);
		expect(text).toContain("\npods: 3\n\n<<<END ATTACHMENT>>>");
		expect(rest).toEqual([image, { type: "resource_link", name: "limits.pdf" }]);
		expect(r.cancels()).toBe(0);
	});

	it("lists its files on the row in the conversation", async () => {
		const [png, txt] = [file("chart.png", "image/png", PNG, 2), file("notes.txt", "text/plain", "pods: 3\n")];
		const r = await handed([withFiles(A, "alpha", [png, txt])]);
		r.release();
		await r.done;

		const rows = r.events.flatMap((e) => (e.kind === "operator_message" && e.messageId === A ? [[e.midTurn, e.attachments]] : []));
		expect(rows).toEqual([[true, [
			{ id: png.id, name: "chart.png", mimeType: "image/png", size: PNG.length, at: 2 },
			{ id: txt.id, name: "notes.txt", mimeType: "text/plain", size: 8 },
		]]]);
	});

	it("sends a picture over 4 MB and a text file over 256 KB as links", async () => {
		const big = file("big.png", "image/png", Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]));
		const long = file("long.txt", "text/plain", "x".repeat(256 * 1024 + 1));
		const r = await handed([withFiles(A, "alpha", [big, long])]);
		r.release();
		await r.done;

		const parts = r.handed()[0] as Record<string, unknown>[];
		expect(parts.map((p) => (p.type === "text" ? "text" : [p.type, p.name]))).toEqual(["text", ["resource_link", "big.png"], ["resource_link", "long.txt"]]);
	});

	it("puts a picture with a place in the text there", async () => {
		const r = await handed([withFiles(A, "see  here", [file("chart.png", "image/png", PNG, 4)])]);
		r.release();
		await r.done;

		const [before, picture, after] = (r.handed()[0] as Record<string, unknown>[]).map(block);
		expect([before, picture]).toEqual([{ type: "text", text: "[From the user. Sent while you work]\nsee [image: chart.png]" }, image]);
		expect((after as { text: string }).text.split("\n")[0]).toBe(" here");
	});

	it("goes in order when two have files", async () => {
		const r = await handed([withFiles(A, "first", [file("a.txt", "text/plain", "AAA")]), withFiles(B, "second", [file("b.txt", "text/plain", "BBB")])]);
		r.release();
		await r.done;

		expect(r.handed().map((p) => r.textOf({ prompt: p as { text?: string }[] }).match(/first|second|AAA|BBB/g))).toEqual([["first", "AAA"], ["second", "BBB"]]);
		expect(r.calls.filter(([what]) => what === "claim")).toEqual([["claim", A], ["claim", B]]);
	});

	it("gives a message whose file is gone back to the line, once, and keeps the turn", async () => {
		const gone = file("gone.png", "image/png", PNG);
		rmSync(gone.path);
		const r = setup({ turn: turn(), images: true, ...more });
		await r.toolRuns();
		r.press(withFiles(A, "alpha", [gone]));
		await r.until(() => r.calls.some(([what]) => what === "unused"), "the give-back");
		await wait(SETTLED);

		expect(r.calls).toEqual([["claim", A], ["unused", A]]);
		expect([r.handed(), r.lines.map((l) => l.id), r.cancels()]).toEqual([[], [A], 0]);
		r.abort.abort();
		await r.done;
	});
});

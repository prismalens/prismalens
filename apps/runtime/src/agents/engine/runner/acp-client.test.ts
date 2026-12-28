// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A harness is an external binary and can die at any moment — wrong version, not
 * authenticated, OOM, killed by the OS. When it does, its pipes error
 * asynchronously, and Node rethrows an unhandled stream `error` event as an
 * uncaught exception. Under `pl up` one process serves the API, the UI and the
 * dispatch loop, so that ended the whole server instead of the one run.
 *
 * The launcher is injectable, so these drive the failure directly rather
 * than racing a real child's exit against a real write — which is exactly what
 * made this hard to catch: the same scenario reproduces only intermittently
 * through a spawned process.
 */
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessChild, HarnessLauncher } from "../launch/types.js";
import {
	type AcpDrift,
	AcpSession,
	CANCEL_GRACE_MS,
	CLOSE_EXIT_MS,
	type AcpStreamItem,
	offeredEffort,
	offeredModes,
	offeredModels,
	reopenPath,
	selectedModel,
} from "./acp-client.js";

/** A child whose stdin fails every write the way a dead peer's pipe does. */
function brokenPipeChild(code: string): HarnessChild {
	const child = new EventEmitter() as EventEmitter & HarnessChild;
	child.stdin = new Writable({
		write(_chunk, _enc, cb) {
			const err: NodeJS.ErrnoException = new Error(`write ${code}`);
			err.code = code;
			cb(err);
		},
	});
	child.stdout = new PassThrough();
	child.stderr = Readable.from([Buffer.from("harness: fatal: not logged in\n")]);
	child.killed = false;
	child.kill = () => true;
	return child;
}

/** A child that accepts writes fine — used to fail stdout in isolation. */
function quietChild(): HarnessChild {
	const child = new EventEmitter() as EventEmitter & HarnessChild;
	child.stdin = new Writable({ write: (_c, _e, cb) => cb() });
	child.stdout = new PassThrough();
	child.stderr = Readable.from([]);
	child.killed = false;
	child.kill = () => true;
	return child;
}

function launcherOf(child: HarnessChild): HarnessLauncher {
	return {
		spawn: () => child,
		destroy: async () => {},
	};
}

function sessionOver(child: HarnessChild): AcpSession {
	return new AcpSession({
		command: "harness",
		args: [],
		cwd: tmpdir(),
		launcher: launcherOf(child),
		permission: { mode: "readOnly" } as never,
		initTimeoutMs: 250,
	});
}

describe("AcpSession when the harness pipe dies", () => {
	for (const code of ["EPIPE", "ERR_STREAM_DESTROYED"]) {
		it(`fails the run instead of crashing the process on ${code}`, async () => {
			const uncaught: Error[] = [];
			const onUncaught = (err: Error) => uncaught.push(err);
			process.on("uncaughtException", onUncaught);

			try {
				const session = sessionOver(brokenPipeChild(code));
				// Before the fix this threw out of the process rather than
				// rejecting: the write error reached an stdin with no `error`
				// listener, and Node rethrew it as an uncaught exception.
				await expect(session.open()).rejects.toThrow();
				// Let any deferred stream error land before we judge.
				await new Promise((r) => setImmediate(r));
			} finally {
				process.off("uncaughtException", onUncaught);
			}

			expect(
				uncaught.map((e) => e.message),
				"a dead harness pipe must never reach the process",
			).toEqual([]);
		});
	}

	it("reports the harness's own stderr as the reason, not a bare write error", async () => {
		const session = sessionOver(brokenPipeChild("EPIPE"));
		await expect(session.open()).rejects.toThrow(
			/harness stdin failed \(write EPIPE\): harness: fatal: not logged in/,
		);
	});

	// The harness exits, its pipe EPIPEs on our write, and its `close` follows a
	// moment later. The EPIPE used to win and the reason lost the exit code and
	// the stderr — the difference between "stdin failed (write EPIPE)" and
	// "harness exited early (code=1): harness: fatal: not logged in", which is
	// the line a user can act on. It also made a macOS CI run flaky (#661).
	it("lets the child's own exit explain an EPIPE, not the write error", async () => {
		const child = brokenPipeChild("EPIPE");
		const session = sessionOver(child);
		const opening = session.open();
		setTimeout(() => child.emit("close", 1, null), 10);

		await expect(opening).rejects.toThrow(
			/harness exited early \(code=1[^)]*\).*not logged in/,
		);
	});

	it("still reports an EPIPE the child never explains", async () => {
		const session = sessionOver(brokenPipeChild("EPIPE"));
		await expect(session.open()).rejects.toThrow(
			/harness stdin failed \(write EPIPE\)/,
		);
	});

	it("hands every stderr chunk to onStderr as it arrives", async () => {
		const child = brokenPipeChild("EPIPE");
		const seen: string[] = [];
		const session = new AcpSession({
			command: "harness",
			args: [],
			cwd: tmpdir(),
			launcher: launcherOf(child),
			permission: { mode: "readOnly" } as never,
			initTimeoutMs: 250,
			onStderr: (chunk) => seen.push(chunk),
		});
		await expect(session.open()).rejects.toThrow(/harness/i);
		expect(seen.join("")).toContain("not logged in");
	});

	it("keeps a UTF-8 character split across two stderr chunks intact", async () => {
		const child = brokenPipeChild("EPIPE");
		const bytes = Buffer.from("harness: café ✓\n");
		const cut = bytes.indexOf(0xa9);
		child.stderr = Readable.from([bytes.subarray(0, cut), bytes.subarray(cut)], {
			objectMode: false,
		});
		const seen: string[] = [];
		const session = new AcpSession({
			command: "harness",
			args: [],
			cwd: tmpdir(),
			launcher: launcherOf(child),
			permission: { mode: "readOnly" } as never,
			initTimeoutMs: 250,
			onStderr: (chunk) => seen.push(chunk),
		});
		await expect(session.open()).rejects.toThrow(/harness/i);
		expect(seen.join("")).toBe("harness: café ✓\n");
	});

	it("survives an error raised on stdout, not just stdin", async () => {
		const uncaught: Error[] = [];
		const onUncaught = (err: Error) => uncaught.push(err);
		process.on("uncaughtException", onUncaught);

		try {
			// stdin is healthy here, so stdout is the only thing that fails.
			const child = quietChild();
			const session = sessionOver(child);
			// Attach the rejection handler BEFORE emitting, or the failure lands
			// as an unhandled rejection instead of on the awaited promise.
			const opening = expect(session.open()).rejects.toThrow(/harness/i);
			setImmediate(() =>
				child.stdout.emit("error", new Error("stdout went away")),
			);
			await opening;
			await new Promise((r) => setImmediate(r));
		} finally {
			process.off("uncaughtException", onUncaught);
		}

		expect(uncaught.map((e) => e.message)).toEqual([]);
	});
});

const FAKE = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"run",
	"__fixtures__",
	"fake-acp-harness.mjs",
);

describe("AcpSession tolerant wire decoding", () => {
	it("an update with an unknown sessionUpdate kind, an unknown tool kind, an extra field and an unknown stopReason is passed through and the turn still ends with done", async () => {
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "tolerant" },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
		});

		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) {
			items.push(item);
		}
		await session.close();

		expect(
			items.some(
				(i) =>
					i.kind === "update" &&
					(i.update as Record<string, unknown>).sessionUpdate ===
						"unknown_session_update_kind" &&
					(i.update as Record<string, unknown>).extraField === "extra_update_val",
			),
		).toBe(true);

		expect(
			items.some(
				(i) =>
					i.kind === "update" &&
					(i.update as Record<string, unknown>).kind === "unknown_tool_kind" &&
					(i.update as Record<string, unknown>).extraField === "extra_tool_val",
			),
		).toBe(true);

		const last = items[items.length - 1];
		expect(last).toEqual({ kind: "done", stopReason: "unknown_stop_reason" });
	});

	it("reports each value the SDK does not know once, never an extra field, and never fails the turn (#639)", async () => {
		const drift: AcpDrift[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "tolerant" },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onDrift: (d) => drift.push(d),
		});
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();

		expect(drift).toHaveLength(3);
		expect(drift).toEqual(
			expect.arrayContaining([
				{ method: "session/update", field: "sessionUpdate", value: "unknown_session_update_kind" },
				{ method: "session/update", field: "kind", value: "unknown_tool_kind" },
				{ method: "session/prompt", field: "stopReason", value: "unknown_stop_reason" },
			]),
		);
		expect(JSON.stringify(drift)).not.toContain("extra");
		expect(items.some((i) => i.kind === "error")).toBe(false);
		expect(items.at(-1)).toEqual({ kind: "done", stopReason: "unknown_stop_reason" });
	});
});

describe("offeredModels (#639)", () => {
	it("reads the model select option, flattening groups, and skips shapes it does not know", () => {
		expect(
			offeredModels([
				{ id: "mode", type: "select", category: "mode", currentValue: "a", options: [{ value: "a", name: "A" }] },
				{
					id: "model",
					type: "select",
					category: "model",
					currentValue: "m1",
					options: [
						{ value: "m1", name: "Model One" },
						{ group: "g", name: "Group", options: [{ value: "m2", name: "Model Two" }, { value: 3 }] },
						"garbage",
					],
				},
				{ id: "model-flag", type: "boolean", category: "model", currentValue: true },
			]),
		).toEqual([
			{ id: "m1", name: "Model One" },
			{ id: "m2", name: "Model Two" },
		]);
		expect(offeredModels(undefined)).toEqual([]);
		expect(offeredModels({ not: "an array" })).toEqual([]);
	});

	it("keeps a `default` entry's description, which names the model it runs (#907)", () => {
		expect(
			offeredModels([
				{
					id: "model",
					type: "select",
					category: "model",
					currentValue: "default",
					options: [
						{ value: "default", name: "Default (recommended)", description: "Opus 5.5" },
						{ value: "claude-opus-5-5", name: "Opus 5.5", description: "" },
					],
				},
			]),
		).toEqual([
			{ id: "default", name: "Default (recommended)", description: "Opus 5.5" },
			{ id: "claude-opus-5-5", name: "Opus 5.5" },
		]);
	});
});

describe("offeredEffort (R4.2)", () => {
	it("reads the thought_level select option with the harness's own default", () => {
		expect(
			offeredEffort([
				{ id: "model", type: "select", category: "model", currentValue: "m1", options: [] },
				{
					id: "reasoning_effort",
					type: "select",
					category: "thought_level",
					currentValue: "medium",
					options: [{ value: "low" }, { value: "medium" }, { value: "high" }, "garbage"],
				},
			]),
		).toEqual({
			id: "reasoning_effort",
			values: ["low", "medium", "high"],
			levels: [
				{ id: "low", name: "low" },
				{ id: "medium", name: "medium" },
				{ id: "high", name: "high" },
			],
			default: "medium",
		});
		expect(
			offeredEffort([{ id: "e", type: "select", category: "thought_level", options: [] }]),
		).toBeNull();
		expect(offeredEffort(undefined)).toBeNull();
	});

	it("flattens grouped thought_level options", () => {
		expect(
			offeredEffort([
				{
					id: "effort",
					type: "select",
					category: "thought_level",
					currentValue: "high",
					options: [
						{ group: "fast", name: "Fast", options: [{ value: "low" }] },
						{ group: "deep", name: "Deep", options: [{ value: "high", name: "High" }] },
						{ value: "max" },
					],
				},
			]),
		).toEqual({
			id: "effort",
			values: ["low", "high", "max"],
			levels: [
				{ id: "low", name: "low" },
				{ id: "high", name: "High" },
				{ id: "max", name: "max" },
			],
			default: "high",
		});
	});
});

describe("offeredModes (#673 w21)", () => {
	it("reads the agent's own mode names from session/new's modes list", () => {
		expect(
			offeredModes({
				sessionId: "s",
				modes: {
					currentModeId: "default",
					availableModes: [
						{ id: "default", name: "Manual", description: "Asks before edits" },
						{ id: "plan", name: "Plan" },
					],
				},
			}),
		).toEqual({
			configId: null,
			modes: [
				{ id: "default", name: "Manual", description: "Asks before edits" },
				{ id: "plan", name: "Plan" },
			],
			current: "default",
		});
	});

	it("reads OpenCode's mode config option, names falling back to ids", () => {
		expect(
			offeredModes({
				configOptions: [
					{
						id: "mode",
						type: "select",
						category: "mode",
						currentValue: "plan",
						options: [{ value: "build", name: "build" }, { value: "plan" }],
					},
				],
			} as never),
		).toEqual({
			configId: "mode",
			modes: [
				{ id: "build", name: "build" },
				{ id: "plan", name: "plan" },
			],
			current: "plan",
		});
		expect(offeredModes(null)).toEqual({ configId: null, modes: [], current: null });
	});
});

describe("selectedModel (#639)", () => {
	it("reads the model select option's currentValue and nothing else", () => {
		expect(
			selectedModel([
				{ id: "mode", type: "select", category: "mode", currentValue: "ask" },
				{ id: "model-flag", type: "boolean", category: "model", currentValue: true },
				{ id: "model", type: "select", category: "model", currentValue: "m2", options: [] },
			]),
		).toBe("m2");
		expect(selectedModel([{ id: "model", type: "select", category: "model", currentValue: "" }])).toBeNull();
		expect(selectedModel(undefined)).toBeNull();
		expect(selectedModel({ not: "an array" })).toBeNull();
	});
});

describe("AcpSession session/load (#747)", () => {
	const over = (loadSession: boolean, resume?: { sessionId: string }) => {
		const wire: string[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: {
				...process.env,
				FAKE_ACP_MODE: "resume",
				...(loadSession ? { FAKE_LOAD_SESSION: "1" } : {}),
			},
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out") wire.push(line);
			},
			...(resume ? { resume } : {}),
		});
		return { session, wire };
	};

	it("drops the replayed history and yields only what follows the load answer", async () => {
		const { session } = over(true, { sessionId: "ses_old" });
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("and now?")) items.push(item);
		await session.close();

		expect(session.sessionId).toBe("ses_old");
		expect(session.replayed).toBe(2);
		expect(JSON.stringify(items)).not.toContain("REPLAYED");
		expect(items[0]).toMatchObject({
			kind: "update",
			update: { content: { text: "Heard: and now?" } },
		});
		expect(items.at(-1)).toEqual({ kind: "done", stopReason: "end_turn" });
	});

	it("refuses to resume a harness that does not advertise loadSession, before any load is sent", async () => {
		const { session, wire } = over(false, { sessionId: "ses_old" });
		await expect(session.open()).rejects.toThrow(
			"fake 0 does not support session/load",
		);
		await session.close();
		expect(wire.some((l) => l.includes("session/load"))).toBe(false);
	});

	it("keeps the session/new id when not resuming", async () => {
		const { session } = over(true);
		await session.open();
		await session.close();
		expect(session.sessionId).toBe("s1");
		expect(session.loadSession).toBe(true);
		expect(session.reopen).toBeNull();
	});
});

describe("AcpSession reopen paths (#942)", () => {
	const reopen = (
		env: Record<string, string>,
		resume: NonNullable<ConstructorParameters<typeof AcpSession>[0]["resume"]>,
	) => {
		const wire: string[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "resume", ...env },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out") wire.push(line);
			},
			resume,
		});
		return { session, wire };
	};
	const turn = async (session: AcpSession) => {
		if (!session.sessionId) await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("and now?")) items.push(item);
		await session.close();
		return JSON.stringify(items);
	};

	it("takes session/resume when the agent offers it, even with loadSession", async () => {
		const { session, wire } = reopen(
			{ FAKE_LOAD_SESSION: "1", FAKE_SESSION_RESUME: "1" },
			{ sessionId: "ses_old" },
		);
		const items = await turn(session);
		expect(session.reopen).toBe("resume");
		expect(session.replayed).toBe(0);
		expect(wire.some((l) => l.includes('"session/resume"'))).toBe(true);
		expect(wire.some((l) => l.includes('"session/load"'))).toBe(false);
		expect(items).toContain("Heard: and now?");
	});

	it("drops and counts anything a session/resume replays anyway", async () => {
		const { session } = reopen(
			{ FAKE_SESSION_RESUME: "replay" },
			{ sessionId: "ses_old" },
		);
		const items = await turn(session);
		expect(session.replayed).toBe(1);
		expect(items).not.toContain("REPLAYED");
	});

	it("ends a load at the replay_complete marker, keeping a state update that precedes the answer", async () => {
		const { session } = reopen(
			{ FAKE_LOAD_SESSION: "1", FAKE_REPLAY_COMPLETE: "1" },
			{ sessionId: "ses_old" },
		);
		const items = await turn(session);
		expect(session.reopen).toBe("load-marker");
		expect(session.replayed).toBe(2);
		expect(items).not.toContain("REPLAYED");
		expect(items).not.toContain("replay_complete");
		expect(items).toContain("after the marker");
	});

	it("counts no state update as history, so a resume that only reports state replayed nothing", async () => {
		const { session } = reopen(
			{ FAKE_SESSION_RESUME: "state" },
			{ sessionId: "ses_old" },
		);
		await turn(session);
		expect(session.replayed).toBe(0);
	});

	it("drops a message with no id that arrives after the answer but before any prompt", async () => {
		const { session } = reopen(
			{ FAKE_SESSION_RESUME: "straggler" },
			{ sessionId: "ses_old" },
		);
		await session.open();
		await new Promise((r) => setTimeout(r, 200));
		const items = await turn(session);
		expect(session.replayed).toBe(1);
		expect(items).not.toContain("REPLAYED");
		expect(items).toContain("Heard: and now?");
	});

	it("keeps a live message whose id equals a stored tool call id", async () => {
		const { session } = reopen(
			{ FAKE_SESSION_RESUME: "1" },
			{ sessionId: "ses_old", known: async () => ["m_live"] },
		);
		const items = await turn(session);
		expect(session.replayed).toBe(0);
		expect(items).toContain("Heard: and now?");
	});

	it("drops history streamed after the load answer by the ids the replay and the stored run hold", async () => {
		const { session } = reopen(
			{ FAKE_LOAD_SESSION: "1", FAKE_LATE_REPLAY: "1" },
			{ sessionId: "ses_old", known: async () => ["t_old"] },
		);
		const items = await turn(session);
		expect(session.reopen).toBe("load-dedupe");
		expect(session.replayed).toBe(5);
		expect(items).not.toContain("REPLAYED");
		expect(items).toContain("Heard: and now?");
	});

	it("starts a fresh session for gemini-cli, whose load answers before its history", async () => {
		const { session, wire } = reopen(
			{ FAKE_LOAD_SESSION: "1", FAKE_AGENT_NAME: "gemini-cli" },
			{ sessionId: "ses_old", fresh: true },
		);
		await turn(session);
		expect(session.reopen).toBe("fresh");
		expect(session.sessionId).toBe("s1");
		expect(wire.some((l) => l.includes('"session/load"'))).toBe(false);
	});

	it("refuses gemini-cli's load when the caller has no conversation to seed a fresh session", async () => {
		const { session, wire } = reopen(
			{ FAKE_LOAD_SESSION: "1", FAKE_AGENT_NAME: "gemini-cli" },
			{ sessionId: "ses_old" },
		);
		await expect(session.open()).rejects.toThrow(
			/gemini-cli 0 cannot reopen a session: .*gemini-cli#29707/,
		);
		await session.close();
		expect(wire.some((l) => l.includes('"session/load"'))).toBe(false);
	});
});

describe("reopenPath (#942)", () => {
	it("prefers resume, then a fresh session for a known-broken load, then a marked load, then dedupe", () => {
		const gemini = { name: "gemini-cli", version: "0.65.0" };
		expect(reopenPath({}, { loadSession: true, sessionCapabilities: { resume: {} } }, false)).toBe("resume");
		expect(reopenPath(gemini, { loadSession: true }, true)).toBe("fresh");
		expect(reopenPath(gemini, { loadSession: true }, false)).toBeNull();
		expect(reopenPath(gemini, { loadSession: true, sessionCapabilities: { resume: {} } }, false)).toBe("resume");
		expect(
			reopenPath({}, { loadSession: true, sessionCapabilities: { replayComplete: {} } as never }, false),
		).toBe("load-marker");
		expect(reopenPath({}, { loadSession: true }, false)).toBe("load-dedupe");
		expect(reopenPath({}, {}, true)).toBe("fresh");
		expect(reopenPath({}, {}, false)).toBeNull();
		expect(reopenPath({}, { sessionCapabilities: { resume: null } }, false)).toBeNull();
	});
});

describe("AcpSession reopen refusals: one chooser (#1334 L3-04)", () => {
	const countMethod = (wire: string[], method: string) =>
		wire.filter((line) => (JSON.parse(line) as { method?: string }).method === method).length;

	const openWith = (
		env: Record<string, string>,
		resume: NonNullable<ConstructorParameters<typeof AcpSession>[0]["resume"]>,
		initTimeoutMs = 5_000,
	) => {
		const wire: string[] = [];
		const incoming: string[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "resume", ...env },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs,
			promptTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out") wire.push(line);
				else incoming.push(line);
			},
			resume,
		});
		return { session, wire, incoming };
	};

	const MISSING_ERRORS = [
		{ name: "Claude -32002", err: { code: -32002, message: "Resource not found" } },
		{ name: "Codex -32002", err: { code: -32002, message: "Session not found: ses_old" } },
		{
			name: "Codex archived -32600",
			err: { code: -32600, message: "Invalid request", data: { reason: "archived" } },
		},
		{ name: "OpenCode -32602 not found", err: { code: -32602, message: "session not found: ses_old" } },
		{
			name: "OpenCode -32602 wrong cwd",
			err: { code: -32602, message: "session ses_old does not belong to cwd /x" },
		},
	] as const;

	it.each(MISSING_ERRORS)(
		"missing on load ($name) with fresh:true falls back to one session/new and records lost",
		async ({ err }) => {
			const { session, wire } = openWith(
				{ FAKE_LOAD_SESSION: "1", FAKE_OPEN_ERROR: JSON.stringify(err) },
				{ sessionId: "ses_old", fresh: true },
			);
			await session.open();
			await session.close();
			expect(countMethod(wire, "session/load")).toBe(1);
			expect(countMethod(wire, "session/new")).toBe(1);
			expect(session.reopen).toBe("fresh");
			expect(session.reopenFailed).toBe(err.message);
			expect((session as unknown as { lost?: string | null }).lost).toBe(err.message);
		},
	);

	it.each(MISSING_ERRORS)(
		"missing on resume ($name) with fresh:true falls back to one session/new and records lost",
		async ({ err }) => {
			const { session, wire } = openWith(
				{ FAKE_SESSION_RESUME: "1", FAKE_OPEN_ERROR: JSON.stringify(err) },
				{ sessionId: "ses_old", fresh: true },
			);
			await session.open();
			await session.close();
			expect(countMethod(wire, "session/resume")).toBe(1);
			expect(countMethod(wire, "session/new")).toBe(1);
			expect(session.reopen).toBe("fresh");
			expect(session.reopenFailed).toBe(err.message);
			expect((session as unknown as { lost?: string | null }).lost).toBe(err.message);
		},
	);

	it.each([
		{ name: "auth -32000 on load", env: { FAKE_LOAD_SESSION: "1" }, err: { code: -32000, message: "Authentication required" }, kind: "auth" },
		{ name: "auth -32603 key on resume", env: { FAKE_SESSION_RESUME: "1" }, err: { code: -32603, message: "invalid x-api-key" }, kind: "auth" },
		{ name: "unclassified -32603 on load", env: { FAKE_LOAD_SESSION: "1" }, err: { code: -32603, message: "boom" }, kind: "unclassified" },
		{ name: "unclassified -32602 on resume", env: { FAKE_SESSION_RESUME: "1" }, err: { code: -32602, message: "cwd must be absolute" }, kind: "unclassified" },
	])(
		"$name rejects with ReopenRefused and starts zero session/new even when fresh:true",
		async ({ env, err, kind }) => {
			const { session, wire } = openWith(
				{ ...env, FAKE_OPEN_ERROR: JSON.stringify(err) },
				{ sessionId: "ses_old", fresh: true },
			);
			let caught: unknown = null;
			try {
				await session.open();
			} catch (e) {
				caught = e;
			} finally {
				await session.close();
			}
			expect(caught?.constructor?.name).toBe("ReopenRefused");
			expect(caught).toMatchObject({
				message: err.message,
				refusal: { kind, said: err.message },
			});
			expect(countMethod(wire, "session/new")).toBe(0);
		},
	);

	it.each([
		{ method: "session/load", env: { FAKE_LOAD_SESSION: "1" } },
		{ method: "session/resume", env: { FAKE_SESSION_RESUME: "1" } },
	])("hang on $method with initTimeoutMs:3000 rejects with timeout ReopenRefused and zero session/new", async ({ method, env }) => {
		// initTimeoutMs also bounds spawn + initialize; 300 ms lost that race on a loaded CI runner.
		const { session, wire } = openWith(
			{ ...env, FAKE_OPEN_HANG: "1" },
			{ sessionId: "ses_old", fresh: true },
			3_000,
		);
		let caught: unknown = null;
		try {
			await session.open();
		} catch (e) {
			caught = e;
		} finally {
			await session.close();
		}
		const expectedSaid = `ACP ${method} timed out after 3000ms`;
		expect(caught?.constructor?.name).toBe("ReopenRefused");
		expect(caught).toMatchObject({
			message: expectedSaid,
			refusal: { kind: "timeout", said: expectedSaid },
		});
		expect(countMethod(wire, "session/new")).toBe(0);
		// The open waits out its real 3 s init budget; about 3.1 s on CI.
	}, 10_000);

	it.each([
		{ method: "session/load", env: { FAKE_LOAD_SESSION: "1" } },
		{ method: "session/resume", env: { FAKE_SESSION_RESUME: "1" } },
	])("stop() while $method hangs rejects open() with a cancellation within CANCEL_GRACE_MS + 1s, not the init timeout, and not ReopenRefused (#1334)", async ({ method, env }) => {
		const { session, wire } = openWith(
			{ ...env, FAKE_OPEN_HANG: "1" },
			{ sessionId: "ses_old", fresh: true },
			CANCEL_GRACE_MS + 5_000,
		);
		const opening = session.open().then(
			() => null,
			(e: unknown) => e,
		);
		await vi.waitFor(
			() =>
				expect(
					wire.filter((l) => (JSON.parse(l) as { method?: string }).method === method),
				).toHaveLength(1),
			{ timeout: 10_000, interval: 10 },
		);
		const stoppedAt = Date.now();
		session.stop(new Error("stopped by operator"));
		const caught = (await opening) as (Error & { refusal?: unknown }) | null;
		const elapsed = Date.now() - stoppedAt;
		await session.close();

		expect(caught).toBeInstanceOf(Error);
		expect(caught?.constructor?.name).not.toBe("ReopenRefused");
		expect(caught?.refusal).toBeUndefined();
		expect(caught?.message).toMatch(/cancel/i);
		expect(elapsed).toBeLessThan(CANCEL_GRACE_MS + 1_000);
		expect(countMethod(wire, "session/new")).toBe(0);
	}, CANCEL_GRACE_MS + 10_000);

	it("stop during fork load cancels opening without starting a new session", async () => {
		const { session, wire } = openWith({ FAKE_LOAD_SESSION: "1", FAKE_FORK: "1", FAKE_OPEN_HANG: "1" }, { fork: { from: "ses_old", messageId: "m_agent", adapter: "0", tail: { prompts: 1, text: "REPLAYED" } } }, CANCEL_GRACE_MS + 5_000);
		const opening = session.open().then(() => null, (error: unknown) => error);
		await vi.waitFor(() => expect(countMethod(wire, "session/load")).toBe(1), { timeout: 10_000 });
		session.stop();
		const caught = await opening as Error | null;
		await session.close();
		expect(caught?.constructor.name).toBe("OpenStopped");
		expect(caught?.message).toBe("cancelled while the session was being set up");
		expect(countMethod(wire, "session/new")).toBe(0);
	}, CANCEL_GRACE_MS + 20_000);

	it.each([
		["Stop", "OpenStopped", "cancelled while the session was being set up", (session: AcpSession) => session.stop()],
		["the agent's exit", "Error", /exited/, (_session: AcpSession, pid: number) => process.kill(pid, "SIGKILL")],
	] as const)("%s ends the wait for what the session opens with, and no session is asked for", async (_what, kind, message, end) => {
		const wire: string[] = [];
		const incoming: string[] = [];
		let pid = 0;
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "ok" },
			permission: () => ({ allow: true, optionId: "once" }),
			onSpawn: (p) => {
				pid = p ?? 0;
			},
			onWire: (d, line) => (d === "out" ? wire : incoming).push(line),
			// A version check that never answers.
			sessionMeta: new Promise(() => {}),
		});
		const opening = session.open().then(() => null, (error: unknown) => error);
		await vi.waitFor(() => expect(incoming.some((line) => line.includes("protocolVersion"))).toBe(true), { timeout: 10_000 });
		end(session, pid);
		const caught = (await opening) as Error | null;
		await session.close();
		expect(caught?.constructor.name).toBe(kind);
		expect(caught?.message).toMatch(message);
		expect(countMethod(wire, "session/new")).toBe(0);
	}, 20_000);

	it("stop after replay_complete cancels a pending load within the grace period", async () => {
		const { session, wire, incoming } = openWith({ FAKE_LOAD_SESSION: "1", FAKE_REPLAY_COMPLETE: "1", FAKE_HANG_AFTER_REPLAY: "1" }, { sessionId: "ses_old", fresh: true }, CANCEL_GRACE_MS + 5_000);
		const opening = session.open().then(() => null, (error: unknown) => error);
		await vi.waitFor(() => expect(incoming.some((line) => line.includes("replay_complete"))).toBe(true), { timeout: 10_000 });
		const stoppedAt = Date.now();
		session.stop();
		const caught = await opening as Error | null;
		const elapsed = Date.now() - stoppedAt;
		await session.close();
		expect(caught?.constructor.name).toBe("OpenStopped");
		expect(caught?.message).toBe("cancelled while the session was being set up");
		expect(elapsed).toBeLessThan(CANCEL_GRACE_MS + 1_000);
		expect(countMethod(wire, "session/new")).toBe(0);
	}, CANCEL_GRACE_MS + 20_000);

	it("missing (-32002) with fresh:false rejects with missing ReopenRefused and zero session/new", async () => {
		const { session, wire } = openWith(
			{
				FAKE_LOAD_SESSION: "1",
				FAKE_OPEN_ERROR: JSON.stringify({ code: -32002, message: "Resource not found" }),
			},
			{ sessionId: "ses_old", fresh: false },
		);
		let caught: unknown = null;
		try {
			await session.open();
		} catch (e) {
			caught = e;
		} finally {
			await session.close();
		}
		expect(caught?.constructor?.name).toBe("ReopenRefused");
		expect(caught).toMatchObject({
			message: "Resource not found",
			refusal: { kind: "missing", said: "Resource not found" },
		});
		expect(countMethod(wire, "session/new")).toBe(0);
	});
});

describe("AcpSession additionalDirectories (#918)", () => {
	const parent = tmpdir();
	const roots = { cwd: join(parent, "api"), additional: [join(parent, "worker")] };
	const sessionNew = async (advertises: boolean) => {
		const wire: string[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: parent,
			roots,
			env: {
				...process.env,
				FAKE_ACP_MODE: "resume",
				...(advertises ? { FAKE_ADDITIONAL_DIRS: "1" } : {}),
			},
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out") wire.push(line);
			},
		});
		await session.open();
		await session.close();
		const sent = wire
			.map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> })
			.find((m) => m.method === "session/new");
		return sent?.params;
	};

	it("starts in the primary repo with the others beside it when the agent advertises them", async () => {
		expect(await sessionNew(true)).toMatchObject({
			cwd: roots.cwd,
			additionalDirectories: roots.additional,
		});
	});

	it("keeps the parent folder that holds every repo when the agent does not", async () => {
		const params = await sessionNew(false);
		expect(params?.cwd).toBe(parent);
		expect(params).not.toHaveProperty("additionalDirectories");
	});
});

describe("AcpSession setMode (#778)", () => {
	/** A harness that answers each request and lets the test push its own notifications. */
	function modalChild(
		session: Record<string, unknown>,
		opts: { refuseMode?: boolean; clampAuto?: boolean } = {},
	) {
		const sent: Array<{ method?: string; params?: Record<string, unknown> }> = [];
		const child = quietChild();
		const stdout = child.stdout as PassThrough;
		child.stdin = new Writable({
			write(chunk, _enc, cb) {
				for (const line of String(chunk).split("\n").filter(Boolean)) {
					const msg = JSON.parse(line);
					if (msg.method === undefined) continue;
					sent.push(msg);
					if (msg.method === "session/set_mode" && opts.refuseMode) {
						stdout.write(
							`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "mode refused" } })}\n`,
						);
						continue;
					}
					if (
						msg.method === "session/set_mode" &&
						opts.clampAuto &&
						msg.params?.modeId === "auto"
					) {
						notify({
							sessionUpdate: "current_mode_update",
							currentModeId: "acceptEdits",
						});
						stdout.write(
							`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`,
						);
						continue;
					}
					const result =
						msg.method === "initialize"
							? { protocolVersion: 1 }
							: msg.method === "session/new"
								? session
								: {};
					stdout.write(
						`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n`,
					);
				}
				cb();
			},
		});
		const notify = (update: Record<string, unknown>) =>
			stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
			);
		return { child, sent, notify };
	}
	const tick = () => new Promise((r) => setTimeout(r, 10));

	it("marks a prompt after the harness exits as unsent", async () => {
		const { child } = modalChild({ sessionId: "s1" });
		const session = sessionOver(child);
		await session.open();
		child.emit("close", 1, null);
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		expect(items).toEqual([{ kind: "error", message: "harness exited early (code=1 signal=null)", unsent: true }]);
		await session.close();
	});

	it("Given the harness switches mode itself, When the old mode is asked for again, Then set_mode is sent", async () => {
		const { child, sent, notify } = modalChild({
			sessionId: "s1",
			modes: {
				currentModeId: "default",
				availableModes: [
					{ id: "default", name: "Default" },
					{ id: "bypassPermissions", name: "Bypass" },
				],
			},
		});
		const session = sessionOver(child);
		await session.open();
		expect(await session.setMode("default")).toBe(true);
		expect(sent.filter((m) => m.method === "session/set_mode")).toHaveLength(0);
		notify({
			sessionUpdate: "current_mode_update",
			currentModeId: "bypassPermissions",
		});
		await tick();
		expect(await session.setMode("default")).toBe(true);
		expect(
			sent.filter((m) => m.method === "session/set_mode").map((m) => m.params?.modeId),
		).toEqual(["default"]);
		await session.close();
	});

	it("Given a mode config option, When the harness reports a new value, Then the old value is asked for again", async () => {
		const option = (currentValue: string) => ({
			id: "mode",
			name: "Mode",
			category: "mode",
			type: "select",
			currentValue,
			options: [
				{ value: "read-only", name: "Read only" },
				{ value: "agent", name: "Agent" },
			],
		});
		const { child, sent, notify } = modalChild({
			sessionId: "s1",
			configOptions: [option("read-only")],
		});
		const session = sessionOver(child);
		await session.open();
		notify({
			sessionUpdate: "config_option_update",
			configOptions: [option("agent")],
		});
		await tick();
		expect(await session.setMode("read-only")).toBe(true);
		expect(
			sent
				.filter((m) => m.method === "session/set_config_option")
				.map((m) => m.params?.value),
		).toEqual(["read-only"]);
		await session.close();
	});

	it("returns false on a JSON-RPC error when setting mode (#673 w21)", async () => {
		const { child } = modalChild(
			{
				sessionId: "s1",
				modes: {
					currentModeId: "default",
					availableModes: [
						{ id: "default", name: "Default" },
						{ id: "bypassPermissions", name: "Bypass" },
					],
				},
			},
			{ refuseMode: true },
		);
		const session = sessionOver(child);
		await session.open();
		const result = await session.setMode("bypassPermissions");
		expect(result).toBe(false);
		await session.close();
	});

	it("sets this.modes.current to the agent's reported mode on clamp (#673 w21)", async () => {
		const { child } = modalChild(
			{
				sessionId: "s1",
				modes: {
					currentModeId: "default",
					availableModes: [
						{ id: "default", name: "Default" },
						{ id: "acceptEdits", name: "Accept Edits" },
						{ id: "auto", name: "Auto" },
					],
				},
			},
			{ clampAuto: true },
		);
		const session = sessionOver(child);
		await session.open();
		const ok = await session.setMode("auto");
		expect(ok).toBe(true);
		expect(session.currentMode).toBe("acceptEdits");
		await session.close();
	});
});

describe("AcpSession permission stream items (#673 w21)", () => {
	it("permission stream items for allowed carry no permission_asked", async () => {
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "ok" },
			permission: () => ({ allow: true, optionId: "once", outcome: "allowed" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
		});
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) {
			items.push(item);
		}
		await session.close();

		const permissions = items.filter((i) => i.kind === "permission");
		expect(permissions.length).toBeGreaterThan(0);
		for (const p of permissions) {
			if (p.kind === "permission") {
				expect(p.outcome).toBe("allowed");
				expect(p.sync).toBe(true);
			}
		}
		expect(items.some((i) => i.kind === "permission_asked")).toBe(false);
	});
});


describe("elicitation/create (#1024)", () => {
	const open = (elicit?: ConstructorParameters<typeof AcpSession>[0]["elicit"]) =>
		new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "elicit" },
			permission: () => ({ allow: true, optionId: "once", outcome: "approved" }),
			...(elicit ? { elicit } : {}),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
		});
	const said = (items: AcpStreamItem[]) =>
		items
			.map((i) =>
				i.kind === "update" && i.update.sessionUpdate === "agent_message_chunk"
					? ((i.update.content as { text?: string })?.text ?? "")
					: "",
			)
			.join("");

	it("declares form elicitation, yields the question as an ask, and returns the answer as form content", async () => {
		const session = open((ask) => ({
			timeoutMs: 60_000,
			outcome: Promise.resolve({
				outcome: "answered",
				answer: {
					kind: "question",
					answers: {
						[ask.kind === "question" ? (ask.questions[0]?.id ?? "") : ""]: {
							options: ["prod"],
							other: "and canary",
						},
					},
				},
			}),
		}));
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		const asked = items.find((i) => i.kind === "elicit_asked");
		expect(asked).toMatchObject({
			ask: { kind: "question", title: "Which environment?" },
		});
		expect(items.find((i) => i.kind === "elicit_closed")).toMatchObject({
			closed: { outcome: "answered" },
		});
		expect(said(items)).toContain(
			'Elicited: {"action":"accept","content":{"question_0":"prod","question_0_custom":"and canary"}}',
		);
	});

	it("a skipped question goes back as an accepted form with no answer, so the agent's turn goes on", async () => {
		const session = open(() => ({
			timeoutMs: 60_000,
			outcome: Promise.resolve({ outcome: "declined", answer: { kind: "decline" } }),
		}));
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(items.find((i) => i.kind === "elicit_closed")).toMatchObject({
			closed: { outcome: "declined" },
		});
		expect(said(items)).toContain('Elicited: {"action":"accept","content":{}}');
		expect(items.at(-1)?.kind).toBe("done");
	});

	it("a policy with nobody to ask declines at once, with no ask shown", async () => {
		const session = open(() => ({ outcome: "unattended" }));
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(items.some((i) => i.kind === "elicit_asked")).toBe(false);
		expect(said(items)).toContain('Elicited: {"action":"decline"}');
	});

	it("a handler that throws declines at once, so the agent is never left waiting (#1024)", async () => {
		const session = open(() => {
			throw new Error("policy broke");
		});
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(said(items)).toContain('Elicited: {"action":"decline"}');
		expect(items.at(-1)?.kind).toBe("done");
	});

	it("without a handler the capability is not declared", async () => {
		const session = open();
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(said(items)).toContain('"action":"not-declared"');
	});
});

describe("run-scoped attachment folder (#1024)", () => {
	it("an agent that advertises additionalDirectories is marked, so a big file is copied and linked as file://", async () => {
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			roots: { cwd: tmpdir(), additional: [join(tmpdir(), "runs", "r1", "attachments")] },
			env: { ...process.env, FAKE_ADDITIONAL_DIRS: "1" },
			permission: () => ({ allow: true, optionId: "once", outcome: "approved" }),
			initTimeoutMs: 5_000,
		});
		await session.open();
		expect(session.takesDirectories).toBe(true);
		await session.close();
	});
});

describe("AcpSession sub-agents (#1025)", () => {
	/** A harness that answers each request; the test pushes updates on any session. */
	function childOf() {
		const sent: Array<{ method?: string; params?: Record<string, unknown> }> = [];
		const child = quietChild();
		const stdout = child.stdout as PassThrough;
		child.stdin = new Writable({
			write(chunk, _enc, cb) {
				for (const line of String(chunk).split("\n").filter(Boolean)) {
					const msg = JSON.parse(line);
					if (msg.method === undefined) continue;
					sent.push(msg);
					if (msg.id === undefined) continue;
					const result =
						msg.method === "initialize"
							? { protocolVersion: 1 }
							: msg.method === "session/new"
								? { sessionId: "root" }
								: {};
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n`);
				}
				cb();
			},
		});
		const notify = (sessionId: string, update: Record<string, unknown>) =>
			stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } })}\n`,
			);
		return { child, sent, notify };
	}
	const tick = () => new Promise((r) => setTimeout(r, 10));

	it("Given initialize, Then it declares sub-agent sessions and the sub-agent transcript meta", async () => {
		const { child, sent } = childOf();
		await sessionOver(child).open();
		const init = sent.find((m) => m.method === "initialize");
		expect(init?.params?.clientCapabilities).toMatchObject({
			subagents: {},
			_meta: { "subagent-transcript": true },
		});
	});

	it("Given a child the agent granted cancel and one it did not, Then only the granted one gets session/cancel, a revoked grant refuses, and the root's cancel is untouched", async () => {
		const { child, sent, notify } = childOf();
		const session = sessionOver(child);
		await session.open();
		notify("root", { sessionUpdate: "subagent_update", sessionId: "a", capabilities: { cancel: {} } });
		notify("root", { sessionUpdate: "subagent_update", sessionId: "b", title: "B" });
		await tick();
		expect(session.cancelSubagent("a")).toBe(true);
		expect(session.cancelSubagent("b")).toBe(false);
		expect(session.cancelSubagent("never-announced")).toBe(false);
		notify("root", { sessionUpdate: "subagent_update", sessionId: "a", capabilities: null });
		await tick();
		expect(session.cancelSubagent("a")).toBe(false);
		expect(
			sent.filter((m) => m.method === "session/cancel").map((m) => m.params?.sessionId),
		).toEqual(["a"]);
	});
});

describe("AcpSession reopen noteReplayed and prelude (#1168)", () => {
	function reopeningChild(onLoad?: (notify: (update: Record<string, unknown>) => void) => void) {
		const sent: Array<{ method?: string; id?: number; params?: Record<string, unknown> }> = [];
		const child = quietChild();
		const stdout = child.stdout as PassThrough;
		const notify = (update: Record<string, unknown>) =>
			stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
			);
		child.stdin = new Writable({
			write(chunk, _enc, cb) {
				for (const line of String(chunk).split("\n").filter(Boolean)) {
					const msg = JSON.parse(line);
					if (msg.method === undefined) continue;
					sent.push(msg);
					if (msg.id === undefined) continue;
					if (msg.method === "initialize") {
						stdout.write(
							`${JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
							})}\n`,
						);
					} else if (msg.method === "session/load") {
						onLoad?.(notify);
						stdout.write(
							`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`,
						);
					} else if (msg.method === "session/prompt") {
						stdout.write(
							`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })}\n`,
						);
					} else {
						stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`);
					}
				}
				cb();
			},
		});
		return { child, sent, notify };
	}

	it("groups replayed user_message_chunks per messageId, or per run of consecutive chunks when there is no messageId", async () => {
		const { child } = reopeningChild((notify) => {
			// Run of chunks with same messageId
			notify({
				sessionUpdate: "user_message_chunk",
				messageId: "m1",
				content: { type: "text", text: "part 1 " },
			});
			notify({
				sessionUpdate: "user_message_chunk",
				messageId: "m1",
				content: { type: "text", text: "part 2" },
			});
			// Different messageId starts a new prompt
			notify({
				sessionUpdate: "user_message_chunk",
				messageId: "m2",
				content: { type: "text", text: "another message" },
			});
			// Conversation boundary between turns
			notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "agent answer" },
			});
			// Run of consecutive chunks with no messageId
			notify({
				sessionUpdate: "user_message_chunk",
				content: { type: "text", text: "no id A " },
			});
			notify({
				sessionUpdate: "user_message_chunk",
				content: { type: "text", text: "no id B" },
			});
			// Next turn with no messageId after another agent chunk
			notify({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "another agent answer" },
			});
			notify({
				sessionUpdate: "user_message_chunk",
				content: { type: "text", text: "no id C" },
			});
		});
		const session = new AcpSession({
			command: "harness",
			args: [],
			cwd: tmpdir(),
			launcher: launcherOf(child),
			permission: { mode: "readOnly" } as never,
			initTimeoutMs: 500,
			resume: { sessionId: "s1" },
		});
		await session.open();
		expect(session.replayedPrompts).toEqual([
			"part 1 part 2",
			"another message",
			"no id A no id B",
			"no id C",
		]);
		await session.close();
	});

	it("increments prelude for a live tool_call before first prompt, but not for replayed history or after first prompt", async () => {
		const { child, notify } = reopeningChild((preLoadNotify) => {
			// In history before load answers: must not increment prelude later
			preLoadNotify({
				sessionUpdate: "tool_call",
				toolCallId: "t_hist",
				kind: "read",
				status: "completed",
			});
		});
		const session = new AcpSession({
			command: "harness",
			args: [],
			cwd: tmpdir(),
			launcher: launcherOf(child),
			permission: { mode: "readOnly" } as never,
			initTimeoutMs: 500,
			resume: { sessionId: "s1" },
		});
		await session.open();

		// Arrives after load answer, but in history: prelude stays 0
		notify({
			sessionUpdate: "tool_call",
			toolCallId: "t_hist",
			kind: "read",
			status: "completed",
		});
		await new Promise((r) => setTimeout(r, 10));
		expect(session.prelude).toBe(0);

		// Arrives after load answer and not in history: increments prelude
		notify({
			sessionUpdate: "tool_call",
			toolCallId: "t_live",
			kind: "read",
			status: "pending",
		});
		await new Promise((r) => setTimeout(r, 10));
		expect(session.prelude).toBe(1);

		// After first prompt goes out: nothing increments prelude
		const stream = session.prompt("go");
		const next = stream.next();
		notify({
			sessionUpdate: "tool_call",
			toolCallId: "t_after_prompt",
			kind: "read",
			status: "pending",
		});
		await next;
		for await (const _item of stream) {}
		expect(session.prelude).toBe(1);

		await session.close();
	});
});

describe("AcpSession authenticate (#1235)", () => {
	// agent-host's fixture: session/new answers only after authenticate, and LOG records the method.
	const GATE = join(
		dirname(fileURLToPath(import.meta.url)),
		"../../../../../../packages/agent-host/src/__fixtures__/method-gate.mjs",
	);
	const open = async (authenticate?: { methodId: string; unlisted?: boolean }) => {
		const wire: string[] = [];
		const session = new AcpSession({
			command: process.execPath,
			args: [GATE],
			cwd: tmpdir(),
			env: { ...process.env, LOG: join(tmpdir(), "acp-gate.log") },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out") wire.push(line);
			},
			...(authenticate ? { authenticate } : {}),
		});
		const opened = await session.open().then(
			() => "open",
			(e: Error) => e.message,
		);
		await session.close();
		const sent = wire
			.map((l) => JSON.parse(l) as { method?: string; params?: unknown })
			.filter((m) => m.method === "authenticate")
			.map((m) => m.params);
		return { opened, sent, sessionId: session.sessionId };
	};

	it("sends the advertised method before session/new, and the session opens", async () => {
		expect(await open({ methodId: "oauth-personal" })).toEqual({
			opened: "open",
			sent: [{ methodId: "oauth-personal" }],
			sessionId: "s1",
		});
	});

	it("never sends a method the agent did not advertise", async () => {
		const r = await open({ methodId: "cursor_login" });
		expect([r.sent, r.opened]).toEqual([[], "Authentication required"]);
	});

	it("sends a method the row marks unlisted though the agent never advertised it (#1236)", async () => {
		expect(await open({ methodId: "xai.api_key", unlisted: true })).toEqual({
			opened: "open",
			sent: [{ methodId: "xai.api_key" }],
			sessionId: "s1",
		});
	});
});

describe("AcpSession.close waits for the agent to exit (#1180)", () => {
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const closeTimed = async (env: Record<string, string>) => {
		let pid = -1;
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "resume", ...env },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			promptTimeoutMs: 5_000,
			onSpawn: (p) => {
				pid = p ?? -1;
			},
		});
		await session.open();
		const started = Date.now();
		await session.close();
		return { ms: Date.now() - started, aliveAfter: alive(pid), pid };
	};

	it("resolves only once an agent that takes 700 ms to exit after SIGTERM has gone, within the bound", async () => {
		const { ms, aliveAfter, pid } = await closeTimed({
			FAKE_TERM_DELAY_MS: "700",
		});
		expect([pid > 0, aliveAfter, ms < CLOSE_EXIT_MS]).toEqual([
			true,
			false,
			true,
		]);
	});

	it("SIGKILLs an agent that ignores SIGTERM once the bound passes, and resolves once it has gone", async () => {
		const { ms, aliveAfter } = await closeTimed({ FAKE_IGNORE_TERM: "1" });
		expect([aliveAfter, ms < 2 * CLOSE_EXIT_MS]).toEqual([false, true]);
	}, 15_000);

	// Windows ends the agent with taskkill /F at once, so it has no SIGTERM grace to wait out.
	it.skipIf(process.platform === "win32")(
		"waits out an agent's own exit after SIGTERM and the whole bound before SIGKILL (skipped on Windows: taskkill /F kills at once)",
		async () => {
			const slow = await closeTimed({ FAKE_TERM_DELAY_MS: "700" });
			const stubborn = await closeTimed({ FAKE_IGNORE_TERM: "1" });
			expect([slow.ms >= 650, stubborn.ms >= CLOSE_EXIT_MS - 50]).toEqual([true, true]);
		},
		20_000,
	);
});

describe("AcpSession turn clock (#1334)", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const silent = (extra: { promptTimeoutMs?: number; onWire?: (d: "in" | "out", l: string) => void } = {}) =>
		new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: "silent" },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			...extra,
		});

	it("with no promptTimeoutMs a turn runs past 15 minutes, and cancel() still ends it", async () => {
		let sent = false;
		const session = silent({
			onWire: (d, line) => {
				if (d === "out" && line.includes("session/prompt")) sent = true;
			},
		});
		await session.open();
		const items: AcpStreamItem[] = [];
		const turn = (async () => {
			for await (const item of session.prompt("go")) items.push(item);
		})();
		// The prompt, and the timer it would arm, exist once it is on the wire; the clock is faked after.
		await vi.waitFor(() => expect(sent).toBe(true), { timeout: 10_000, interval: 10 });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await vi.advanceTimersByTimeAsync(16 * 60_000);
		expect(items).toEqual([]);
		session.cancel();
		await turn;
		expect(items.at(-1)).toEqual({ kind: "done", stopReason: "cancelled" });
		await session.close();
	}, 15_000);

	it("a promptTimeoutMs still fails a turn that outruns it with the error naming it", async () => {
		const session = silent({ promptTimeoutMs: 200 });
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(items.at(-1)).toMatchObject({
			kind: "error",
			message: expect.stringContaining("session/prompt timed out after 200ms"),
		});
	});
});

describe("AcpSession.stop ends a turn the agent will not end (#1334)", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};

	/** A session on a harness in `mode`, opened, with its prompt's wire line and its pid noted. */
	async function opened(mode: "deaf" | "silent") {
		const seen = { sent: false, pid: -1 };
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			env: { ...process.env, FAKE_ACP_MODE: mode },
			permission: () => ({ allow: true, optionId: "once" }),
			initTimeoutMs: 5_000,
			onWire: (d, line) => {
				if (d === "out" && line.includes("session/prompt")) seen.sent = true;
			},
			onSpawn: (p) => {
				seen.pid = p ?? -1;
			},
		});
		await session.open();
		return { session, seen };
	}

	/** Drives `session.prompt` into `items`, on real timers until the prompt is on the wire, then on a faked clock. */
	async function prompting(session: AcpSession, seen: { sent: boolean }, text = "go") {
		const items: AcpStreamItem[] = [];
		const turn = (async () => {
			for await (const item of session.prompt(text)) items.push(item);
		})();
		await vi.waitFor(() => expect(seen.sent).toBe(true), { timeout: 10_000, interval: 10 });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		return { items, turn };
	}

	it("a harness that ignores session/cancel: the turn ends cancelled after CANCEL_GRACE_MS, not before, and the session is closed", async () => {
		expect(CANCEL_GRACE_MS).toBe(10_000);
		const { session, seen } = await opened("deaf");
		const { items, turn } = await prompting(session, seen);

		session.stop();
		await vi.advanceTimersByTimeAsync(9_999);
		expect(items).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		await turn;
		expect(items).toEqual([{ kind: "done", stopReason: "cancelled", forced: true }]);

		// Stop has started teardown. Every caller joins it before releasing the program.
		const closing = session.close();
		expect(session.close()).toBe(closing);
		await vi.advanceTimersByTimeAsync(CLOSE_EXIT_MS);
		await closing;
		vi.useRealTimers();
		expect(alive(seen.pid)).toBe(false);
		const after: AcpStreamItem[] = [];
		for await (const item of session.prompt("again")) after.push(item);
		expect(after).toEqual([{ kind: "error", message: "ACP session closed", unsent: true }]);
	}, 15_000);

	it("cancel() alone arms no grace: a turn the agent ignores stays open, and the session stays open (steer's send now)", async () => {
		const { session, seen } = await opened("deaf");
		const { items, turn } = await prompting(session, seen);

		session.cancel();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(items).toEqual([]);
		expect(alive(seen.pid)).toBe(true);

		await session.close();
		await turn;
		expect(items.at(-1)).toMatchObject({ kind: "error" });
	}, 15_000);

	it("a harness that answers session/cancel in time ends the turn itself, and the session is not closed after the grace passes", async () => {
		const { session, seen } = await opened("silent");
		const first = await prompting(session, seen);

		session.stop();
		await first.turn;
		expect(first.items).toEqual([{ kind: "done", stopReason: "cancelled" }]);

		await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS + 1);
		vi.useRealTimers();
		expect(alive(seen.pid)).toBe(true);
		seen.sent = false;
		const second = await prompting(session, seen, "once more");
		expect(second.items).toEqual([]);
		session.cancel();
		await second.turn;
		expect(second.items).toEqual([{ kind: "done", stopReason: "cancelled" }]);
		await session.close();
	}, 15_000);
});

describe("AcpSession setConfigOption", () => {
	/** An agent holding one option, answering each set with the value asked for. */
	async function opened(option: Record<string, unknown>) {
		const sent: Array<{ method: string; params: unknown }> = [];
		const child = quietChild();
		const stdout = child.stdout as PassThrough;
		child.stdin = new Writable({
			write(chunk, _enc, cb) {
				for (const line of String(chunk).split("\n").filter(Boolean)) {
					const msg = JSON.parse(line);
					if (msg.method === undefined) continue;
					sent.push({ method: msg.method, params: msg.params });
					const result =
						msg.method === "initialize"
							? { protocolVersion: 1 }
							: msg.method === "session/new"
								? { sessionId: "s1", configOptions: [option] }
								: { configOptions: [{ ...option, currentValue: msg.params.value }] };
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n`);
				}
				cb();
			},
		});
		const session = sessionOver(child);
		await session.open();
		const sets = () => sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params);
		return { session, sets };
	}

	it.each([true, false])("sends %s as a typed boolean and answers that boolean", async (value) => {
		const { session, sets } = await opened({ id: "fast", name: "Fast", type: "boolean", currentValue: !value });
		expect(await session.setConfigOption("fast", value)).toBe(value);
		expect(sets()).toStrictEqual([{ sessionId: "s1", configId: "fast", type: "boolean", value }]);
		await session.close();
	});

	it("sends a string with no type and answers the value the option now holds", async () => {
		const { session, sets } = await opened({
			id: "effort",
			name: "Effort",
			type: "select",
			currentValue: "low",
			options: [
				{ value: "low", name: "Low" },
				{ value: "high", name: "High" },
			],
		});
		expect(await session.setConfigOption("effort", "high")).toBe("high");
		expect(sets()).toStrictEqual([{ sessionId: "s1", configId: "effort", value: "high" }]);
		await session.close();
	});
});

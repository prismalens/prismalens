// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a session starts, and that all of it is gone once the session is: processes, waits and turns. */
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as clock from "../clock.js";
import type { HarnessChild } from "../launch/types.js";
import { denyAllPolicy } from "../run/permission.js";
import { AcpSession, type AcpSessionConfig, type AcpStreamItem, CANCEL_GRACE_MS } from "./acp-client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, "../run/__fixtures__/fake-acp-harness.mjs");
const FAMILY = join(HERE, "__fixtures__/family-agent.mjs");
const HOST = join(HERE, "__fixtures__/session-host.mjs");
const RUNTIME = join(HERE, "../../../..");
const STOPPED = "cancelled while the session was being set up";
const TEN_MINUTES = 600_000;

afterEach(() => {
	clock.useTimers(null);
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
/** Which of `pids` still run, once none does or 10 s have passed. */
const left = async (pids: number[]) => {
	const until = Date.now() + 10_000;
	while (pids.some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
	return pids.filter(alive);
};
const settled = (work: Promise<unknown>) =>
	work.then(
		() => null,
		(error: Error) => error,
	);
const tick = () => new Promise<void>((r) => setImmediate(r));

/** The app's timers, real but counted: `armed` holds how long each one still armed waits. */
function countTimers() {
	const armed = new Map<unknown, { ms: number | undefined; run: () => void }>();
	clock.useTimers({
		setTimeout: ((run: () => void, ms?: number) => {
			const timer = setTimeout(() => {
				armed.delete(timer);
				run();
			}, ms);
			armed.set(timer, { ms, run });
			return timer;
		}) as typeof setTimeout,
		clearTimeout: ((timer: NodeJS.Timeout) => {
			armed.delete(timer);
			clearTimeout(timer);
		}) as typeof clearTimeout,
		setInterval,
		clearInterval,
	});
	return {
		waits: () => [...armed.values()].map((t) => t.ms),
		/** Runs the timers of `ms` now, as if their time had come. */
		fire: (ms: number) => {
			for (const [timer, t] of armed)
				if (t.ms === ms) {
					armed.delete(timer);
					clearTimeout(timer as NodeJS.Timeout);
					t.run();
				}
		},
	};
}

type Sent = { id?: number; method?: string; params?: Record<string, unknown> };

/** An in-process agent that answers setup by itself; a test answers the rest through `say`. */
function agent(config: Partial<AcpSessionConfig> = {}, init: Record<string, unknown> = {}) {
	const sent: Sent[] = [];
	const signals: string[] = [];
	const stdout = new PassThrough();
	const say = (msg: Record<string, unknown>) =>
		stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
	const child = new EventEmitter() as EventEmitter & HarnessChild;
	child.stdin = new Writable({
		write(chunk, _enc, cb) {
			const msg = JSON.parse(String(chunk)) as Sent;
			sent.push(msg);
			if (msg.method === "initialize") say({ id: msg.id, result: { protocolVersion: 1, ...init } });
			if (msg.method === "session/new") say({ id: msg.id, result: { sessionId: "s1" } });
			cb();
		},
	});
	child.stdout = stdout;
	child.stderr = Readable.from([]);
	child.killed = false;
	child.kill = (signal = "SIGTERM") => {
		child.killed = true;
		signals.push(signal);
		return true;
	};
	const launcher = { spawn: vi.fn(() => child), destroy: async () => {} };
	const session = new AcpSession({
		command: "harness",
		args: [],
		cwd: tmpdir(),
		launcher,
		permission: denyAllPolicy,
		initTimeoutMs: 1_000,
		...config,
	});
	const methods = () => sent.flatMap((m) => (m.method ? [m.method] : []));
	/** Answers the last prompt. */
	const end = (stopReason: string) =>
		say({ id: sent.findLast((m) => m.method === "session/prompt")?.id, result: { stopReason } });
	return { session, child, launcher, signals, methods, say, end };
}

/** Reads a turn into `items` as it runs. */
function read(stream: AsyncGenerator<AcpStreamItem>) {
	const items: AcpStreamItem[] = [];
	const over = (async () => {
		for await (const item of stream) items.push(item);
	})();
	return { items, over };
}

describe("a session whose setup ends early", () => {
	it("ends an agent it started when a step after the spawn throws, and fails with that step's error", async () => {
		let pid = -1;
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			cwd: tmpdir(),
			permission: denyAllPolicy,
			onSpawn: (p) => {
				pid = p ?? -1;
				throw new Error("the process was not recorded");
			},
		});
		try {
			expect((await settled(session.open()))?.message).toBe("the process was not recorded");
			expect(pid).toBeGreaterThan(0);
			expect(await left([pid])).toEqual([]);
		} finally {
			await session.close();
		}
	}, 30_000);

	it("a Stop before open starts no agent", async () => {
		const { session, launcher, methods } = agent();
		session.stop();
		const error = await settled(session.open());
		await session.close();
		expect([error?.constructor.name, error?.message]).toEqual(["OpenStopped", STOPPED]);
		expect(launcher.spawn).toHaveBeenCalledTimes(0);
		expect(methods()).toEqual([]);
	});

	it("a Stop as the agent is spawned sends it nothing and ends it", async () => {
		const { session, signals, methods } = agent({ onSpawn: () => session.stop() });
		const error = await settled(session.open());
		await session.close();
		expect([error?.constructor.name, error?.message]).toEqual(["OpenStopped", STOPPED]);
		expect(methods()).toEqual([]);
		expect(signals).toEqual(["SIGTERM"]);
	});

	it("a Stop that lands with the answer to session/new fails the open, and no prompt is sent after it", async () => {
		const { session, methods } = agent({
			onWire: (direction, line) => {
				if (direction === "in" && line.includes('"sessionId":"s1"')) queueMicrotask(() => session.stop());
			},
		});
		const error = await settled(session.open());
		const { items, over } = read(session.prompt("go"));
		await tick();
		expect(methods()).not.toContain("session/prompt");
		await over;
		await session.close();
		expect([error?.constructor.name, error?.message]).toEqual(["OpenStopped", STOPPED]);
		expect(items).toEqual([{ kind: "error", message: "ACP session closed", unsent: true }]);
	});

	it("a Stop between the open and the first prompt keeps that prompt from being sent", async () => {
		const { session, methods } = agent();
		await session.open();
		session.stop();
		const { items, over } = read(session.prompt("go"));
		await tick();
		expect(methods()).toEqual(["initialize", "session/new", "session/cancel"]);
		await over;
		await session.close();
		expect(items).toEqual([{ kind: "error", message: STOPPED, unsent: true }]);
	});
});

describe("closing a session", () => {
	it("a second close while the first still waits for the agent to exit waits for the same exit", async () => {
		const { session, child, signals } = agent();
		// Any pid: the fake's own kill is the only one called.
		child.pid = 1;
		await session.open();
		const done: string[] = [];
		const first = session.close().then(() => done.push("first"));
		await tick();
		expect(signals).toEqual(["SIGTERM"]);
		const second = session.close().then(() => done.push("second"));
		await tick();
		expect(done).toEqual([]);
		child.emit("close", null, "SIGTERM");
		await Promise.all([first, second]);
		expect(done).toEqual(["first", "second"]);
		expect(signals).toEqual(["SIGTERM"]);
	});

	it("ends the wait for the agent's sign-in, and leaves no timer armed", async () => {
		const timers = countTimers();
		const { session } = agent({}, { agentCapabilities: { _meta: { authStatus: {} } } });
		await session.open();
		const status = session.authStatus(TEN_MINUTES);
		expect(timers.waits()).toEqual([TEN_MINUTES]);
		await session.close();
		expect(timers.waits()).toEqual([]);
		expect(await status).toBeNull();
	});

	it("a request made after the agent exited fails at once with why it exited", async () => {
		const timers = countTimers();
		const { session, child } = agent();
		await session.open();
		child.emit("close", 1, null);
		const error = await settled(session.setConfigOption("effort", "high"));
		await session.close();
		expect(error?.message).toBe("harness exited early (code=1 signal=null)");
		expect(timers.waits()).toEqual([]);
	});

	it("leaves no timer, no agent and no child of the agent", async () => {
		const timers = countTimers();
		const session = new AcpSession({
			command: process.execPath,
			args: [FAMILY],
			cwd: tmpdir(),
			permission: denyAllPolicy,
			promptTimeoutMs: TEN_MINUTES,
			limits: { wallClockMs: TEN_MINUTES },
		});
		await session.open();
		const { items, over } = read(session.prompt("go"));
		await over;
		expect(timers.waits()).toEqual([TEN_MINUTES]);
		await session.close();
		expect(timers.waits()).toEqual([]);
		expect(items).toHaveLength(2);
		const said = items[0] as { update: { content: { text: string } } };
		const pids = JSON.parse(said.update.content.text) as { agent: number; child: number };
		expect(await left([pids.agent, pids.child])).toEqual([]);
	}, 30_000);

	it("leaves nothing that keeps the program running: it ends by itself, its agent and the agent's child gone", async () => {
		const host = spawn(process.execPath, ["--import", "tsx", HOST], {
			cwd: RUNTIME,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		let out = "";
		let err = "";
		host.stdout.on("data", (chunk) => (out += chunk));
		host.stderr.on("data", (chunk) => (err += chunk));
		const late = setTimeout(() => host.kill("SIGKILL"), 60_000);
		const [code, signal] = await once(host, "close");
		clearTimeout(late);
		expect([code, signal], err).toEqual([0, null]);
		const pids = JSON.parse(out) as { agent: number; child: number };
		expect(await left([pids.agent, pids.child])).toEqual([]);
	}, 90_000);
});

describe("a turn's own end", () => {
	it("a run past its wall clock ends the turn with the limit it passed, and ends the agent", async () => {
		const timers = countTimers();
		let pid = -1;
		const session = new AcpSession({
			command: process.execPath,
			args: [FAKE],
			// The fake reports a cwd that differs from its own, and macOS links the temp folder.
			cwd: realpathSync(tmpdir()),
			env: { ...process.env, FAKE_ACP_MODE: "deaf" },
			permission: denyAllPolicy,
			limits: { wallClockMs: TEN_MINUTES },
			onSpawn: (p) => {
				pid = p ?? -1;
			},
		});
		await session.open();
		const { items, over } = read(session.prompt("go"));
		timers.fire(TEN_MINUTES);
		await over;
		await session.close();
		expect(items).toEqual([
			{ kind: "error", message: "harness exceeded its wall-clock limit (600000ms) and was killed" },
		]);
		expect(await left([pid])).toEqual([]);
		expect(timers.waits()).toEqual([]);
	}, 30_000);

	it("a Stop the agent answered never ends the turn after it, once its grace has passed", async () => {
		const { session, methods, end } = agent();
		await session.open();
		const first = read(session.prompt("one"));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		session.stop();
		end("cancelled");
		await first.over;
		expect(first.items).toEqual([{ kind: "done", stopReason: "cancelled" }]);
		const second = read(session.prompt("two"));
		await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS + 1);
		expect(second.items).toEqual([]);
		end("end_turn");
		await second.over;
		expect(second.items).toEqual([{ kind: "done", stopReason: "end_turn" }]);
		expect(methods().filter((m) => m === "session/cancel")).toHaveLength(1);
		await session.close();
	});

	it("a late cancel and Stop of one session never reach another", async () => {
		const a = agent();
		const b = agent();
		await a.session.open();
		await b.session.open();
		const turnA = read(a.session.prompt("one"));
		a.end("end_turn");
		await turnA.over;
		const turnB = read(b.session.prompt("two"));
		a.session.cancel();
		a.session.stop();
		await a.session.close();
		await tick();
		expect(turnB.items).toEqual([]);
		expect(b.methods()).toEqual(["initialize", "session/new", "session/prompt"]);
		expect([a.signals, b.signals]).toEqual([["SIGTERM"], []]);
		b.end("end_turn");
		await turnB.over;
		expect(turnB.items).toEqual([{ kind: "done", stopReason: "end_turn" }]);
		await b.session.close();
	});
});

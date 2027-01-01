// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** `session/cancel` names no prompt, so a Send now with no turn open must not reach the next one. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanonicalEvent } from "@prismalens/wire/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProcessLauncher } from "../launch/process.js";
import { AcpSession } from "../runner/acp-client.js";
import { denyAllPolicy } from "./permission.js";
import { type QueuePort, runThread, type SteerLine } from "./run-thread.js";
import { lineQueue } from "./__fixtures__/line-queue.js";
import { readJsonl } from "./__fixtures__/read-jsonl.js";

type Options = Parameters<typeof runThread>[0];
interface Message {
	dir: "in" | "out";
	id?: number;
	method?: string;
	params?: { prompt?: { text?: string }[]; status?: string };
	result?: { stopReason?: string };
}

const AGENT = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "send-now-agent.mjs");
const A = "aaaaaaaa-1111-4222-8333-444455556666";
const B = "bbbbbbbb-1111-4222-8333-444455556666";
const C = "cccccccc-1111-4222-8333-444455556666";
const person = { kind: "person" } as const;

const dirs: string[] = [];
const tmp = () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-send-now-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** What the agent saw, as `prompt <words>`, `answer <stop reason>`, `cancel` and `helper <state>`. */
function agentLog() {
	const path = join(tmp(), "agent.jsonl");
	const lines = () =>
		(existsSync(path) ? readJsonl<Message>(path) : []).flatMap((m) => {
			if (m.method === "session/prompt") return [`prompt ${(m.params?.prompt ?? []).map((p) => p.text ?? "").join("\n")}`];
			if (m.method === "session/cancel") return ["cancel"];
			if (m.method === "opencode/session/child_update") return [`helper ${m.params?.status}`];
			return m.dir === "out" && m.result?.stopReason ? [`answer ${m.result.stopReason}`] : [];
		});
	return { path, lines };
}

async function run(log: string, extra: Partial<Options>) {
	const events: CanonicalEvent[] = [];
	for await (const event of runThread({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { thread: { subject: "none" } },
		harness: "opencode",
		descriptor: {
			binary: process.execPath,
			acpArgs: () => [AGENT],
			acpEnv: () => ({}),
			configFiles: () => ({ "marker.json": "{}" }),
		},
		cwd: tmp(),
		runDir: tmp(),
		env: { ...process.env, AGENT_LOG: log },
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
		brief: "opening",
		...extra,
	}))
		events.push(event);
	return events;
}
const said = (events: CanonicalEvent[]) => events.flatMap((e) => (e.kind === "agent_step" && e.text ? [e.text] : []));

describe("Send now while a helper outlives its turn", () => {
	it.each([{ presses: 1 }, { presses: 2 }])("pressed $presses time(s) at once, cancels once and gives each later message its own turn", async ({ presses }) => {
		const log = agentLog();
		const lines: SteerLine[] = [
			{ id: A, text: "bg", origin: person },
			{ id: B, text: "beta", origin: person },
			{ id: C, text: "gamma", origin: person },
		];
		let interrupt: (turnId: number) => boolean = () => false;
		let pressed: Promise<boolean[]> = Promise.resolve([]);
		const ends: unknown[] = [];
		const queue: QueuePort = {
			claim: async () => lines.shift() ?? null,
			started: async (ids, turnId) => {
				if (ids[0] !== A) return;
				pressed = (async () => {
					await vi.waitUntil(() => log.lines().includes("helper running") && log.lines().at(-1) === "answer end_turn", { timeout: 15_000, interval: 20 });
					// The run reads that answer and starts to follow the helper.
					await new Promise((r) => setTimeout(r, 200));
					return Array.from({ length: presses }, () => interrupt(turnId));
				})();
			},
			ended: async (ids, end) => {
				if (ids.length) ends.push([ids[0], end.outcome, end.sent]);
			},
			onInterrupt: (stop) => {
				interrupt = stop;
				return () => {};
			},
		};

		const events = await run(log.path, { queue });

		expect(await pressed).toEqual(Array.from({ length: presses }, () => true));
		expect(log.lines().slice(2)).toEqual([
			"prompt bg",
			"helper running",
			"answer end_turn",
			"cancel",
			"helper interrupted",
			"prompt beta",
			"answer end_turn",
			"prompt gamma",
			"answer end_turn",
		]);
		expect(ends).toEqual([
			[A, "stopped", true],
			[B, "done", true],
			[C, "done", true],
		]);
		expect(said(events).slice(-2)).toEqual(["Heard: beta", "Heard: gamma"]);
	}, 30_000);

	it("ends the wait for the helper even when a cancel went out before the wait began", async () => {
		const log = agentLog();
		const session = new AcpSession({
			command: process.execPath,
			args: [AGENT],
			cwd: tmp(),
			env: { ...process.env, AGENT_LOG: log.path } as Record<string, string>,
			launcher: createProcessLauncher(),
			permission: denyAllPolicy,
			initTimeoutMs: 10_000,
		});
		try {
			await session.open();
			for await (const _ of session.prompt("bg"));
			expect(session.awaitsSubagents).toBe(true);

			session.cancel();
			const wait = session.followSubagents();
			const first = wait.next();
			session.cancel();

			expect((await first).value).toEqual({ kind: "done", stopReason: "cancelled" });
			await wait.return(undefined);
			await vi.waitUntil(() => log.lines().includes("helper interrupted"), { timeout: 5_000 });
			expect(log.lines().filter((l) => l === "cancel")).toEqual(["cancel"]);
		} finally {
			await session.close();
		}
	}, 30_000);
});

it("a Send now that lands between two turns leaves its own message running", async () => {
	const log = agentLog();
	const queue = lineQueue();
	let sent = false;

	const events = await run(log.path, {
		queue: queue.port,
		onTurn: async (phase) => {
			if (phase !== "end" || sent) return;
			sent = true;
			queue.sendNow({ id: B, text: "beta", origin: person });
		},
	});

	expect(log.lines().slice(1)).toEqual(["answer end_turn", "prompt beta", "answer end_turn"]);
	expect(said(events).at(-1)).toBe("Heard: beta");
	expect(events.at(-1)?.kind).toBe("branch_done");
}, 30_000);

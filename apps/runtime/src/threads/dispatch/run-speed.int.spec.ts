// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A thread's effort and speed over real HTTP and SQLite, up to what its agent is sent.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	installFakeAgent,
	loadSession,
} from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	eventually,
	type Thread,
	ScenarioApp,
} from "../../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 }); // up to three short fake turns

const pl = new ScenarioApp();

const select = (id: string, category: string, currentValue: string, values: string[]) => ({
	id,
	name: id,
	category,
	type: "select",
	currentValue,
	options: values.map((value) => ({ value, name: value })),
});

beforeAll(async () => {
	const script = loadSession("session-boundaries") as unknown as {
		configOptions: unknown[];
	};
	script.configOptions.push(
		select("effort", "thought_level", "medium", ["low", "medium", "high"]),
		select("fast", "speed", "off", ["off", "fast", "ultrafast"]),
	);
	const file = join(pl.workspace, "speed.json");
	writeFileSync(file, JSON.stringify(script));
	installFakeAgent(join(pl.workspace, "harness-bin"), {
		session: file,
		stateDir: pl.fakeState,
	});
	await pl.boot();
	// Titles off: the thread namer opens its own session beside turn 1.
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
}, 180_000); // a cold boot under the sandbox profile passes 60 s

afterAll(async () => {
	await pl.dispose();
});

type ThreadRow = Thread & { model?: string | null; liveTurn?: string | null };

const eventsOf = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;

/** The config options sessions were sent, oldest first. */
function configLog() {
	const file = join(pl.fakeState, "config.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { sessionId: string; configId: string; value: string });
}

/** The agent's own session now holds `value`, as when it is changed outside PrismaLens. */
const agentHolds = (sessionId: string, configId: string, value: string) =>
	appendFileSync(
		join(pl.fakeState, "config.jsonl"),
		`${JSON.stringify({ sessionId, configId, value, took: true })}\n`,
	);

/** Sends one turn, waits for it to end, and answers what that turn alone did. */
async function turn(id: string | null, body: Record<string, unknown>) {
	const before = id ? (await eventsOf(id)).length : 0;
	const sentBefore = configLog().length;
	let threadId = id;
	if (threadId) {
		const res = await pl.fetchAs("POST", `${threadPath(threadId)}/messages`, body);
		expect(res.status).toBe(202);
	} else {
		threadId = (
			await pl.api<{ threadId: string }>("/threads", {
				method: "POST",
				body: { subject: { kind: "none" }, ...body },
			})
		).threadId;
	}
	const done = await eventually(
		async () => ({
			thread: await pl.api<ThreadRow>(threadPath(threadId)),
			events: (await eventsOf(threadId)).slice(before),
		}),
		({ thread, events }) =>
			events.some((e) => e.kind === "branch_done" || e.kind === "error") &&
			!["pending", "running"].includes(thread.status) &&
			!thread.liveTurn,
		"the turn ends",
		30_000,
	);
	expect(done.thread.status).toBe("completed");
	const { thread } = await pl.prisma();
	const row = (await thread.findUnique({ where: { id: threadId } })) as unknown as {
		effort: string | null;
		speed: string | null;
	};
	return {
		id: threadId,
		sessionId: done.thread.acpSessionId as string,
		model: done.thread.model,
		row: { effort: row.effort, speed: row.speed },
		config: done.events.flatMap((e) =>
			e.kind === "session_config" ? [`${e.option}=${e.value}:${e.accepted}`] : [],
		).sort(),
		sent: configLog()
			.slice(sentBefore)
			.filter((c) => c.configId === "effort" || c.configId === "fast")
			.map((c) => `${c.configId}=${c.value}`)
			.sort(),
	};
}

const start = (choice: Record<string, unknown>) =>
	turn(null, { text: "hello", harness: "claude-code", ...choice });

describe("a thread's speed and effort", () => {
	it("stores the speed from the start of a thread and runs the agent at it", async () => {
		const first = await start({ effort: "high", speed: "fast" });
		expect(first.row).toEqual({ effort: "high", speed: "fast" });
		expect(first.config).toEqual(["effort=high:true", "speed=fast:true"]);
		expect(first.sent).toEqual(["effort=high", "fast=fast"]);
	});

	it("runs a follow-up naming neither at the thread's stored effort and speed", async () => {
		const first = await start({ effort: "high", speed: "fast" });
		agentHolds(first.sessionId, "fast", "off");

		const next = await turn(first.id, { text: "and now?" });
		expect(next.config).toEqual(["effort=high:true", "speed=fast:true"]);
		expect(next.sent).toEqual(["effort=high", "fast=fast"]);
		expect(next.row).toEqual({ effort: "high", speed: "fast" });
	});

	it("drops an effort the model doesn't offer, so the next turn asks for none", async () => {
		const first = await start({ effort: "high" });

		const named = await turn(first.id, { text: "harder", effort: "ultra" });
		expect(named.config).toEqual(["effort=ultra:false"]);
		expect(named.sent).toEqual([]);
		expect(named.row.effort).toBeNull();

		const next = await turn(first.id, { text: "and now?" });
		expect(next.config.filter((c) => c.startsWith("effort="))).toEqual([]);
		expect(next.sent).toEqual([]);
		expect(next.row.effort).toBeNull();
	});

	it("starts a thread on an effort the model doesn't offer, and keeps none", async () => {
		const first = await start({ effort: "ultra" });
		expect(first.config).toEqual(["effort=ultra:false"]);
		expect(first.sent).toEqual([]);
		expect(first.row.effort).toBeNull();
	});

	it("keeps the effort a follow-up names for the next one that names none", async () => {
		const first = await start({ effort: "high" });

		const named = await turn(first.id, { text: "quicker", effort: "low" });
		expect(named.sent).toEqual(["effort=low"]);
		expect(named.row.effort).toBe("low");

		const next = await turn(first.id, { text: "and now?" });
		// The first follow-up stored the served model, so later turns name it.
		expect(next.config).toEqual(["effort=low:true", "model=default:true"]);
		expect(next.sent).toEqual(["effort=low"]);
		expect(next.row.effort).toBe("low");
	});

	it("runs a follow-up at the effort and speed it names, and stores both for the next", async () => {
		const first = await start({ effort: "high", speed: "fast" });

		const named = await turn(first.id, { text: "slow down", effort: "low", speed: "off" });
		expect(named.config).toEqual(["effort=low:true", "speed=off:true"]);
		expect(named.sent).toEqual(["effort=low", "fast=off"]);
		expect(named.row).toEqual({ effort: "low", speed: "off" });

		agentHolds(first.sessionId, "fast", "fast");
		const next = await turn(first.id, { text: "and now?" });
		// The first follow-up stored the served model, so later turns name it.
		expect(next.config).toEqual([
			"effort=low:true",
			"model=default:true",
			"speed=off:true",
		]);
		expect(next.sent).toEqual(["effort=low", "fast=off"]);
		expect(next.row).toEqual({ effort: "low", speed: "off" });
	});

	it("drops a speed the agent doesn't offer, so the next turn asks for none", async () => {
		const first = await start({ speed: "warp" });
		expect(first.config).toEqual(["speed=warp:false"]);
		expect(first.sent).toEqual([]);
		expect(first.row.speed).toBeNull();

		const next = await turn(first.id, { text: "and now?" });
		expect(next.config.filter((c) => c.startsWith("speed="))).toEqual([]);
		expect(next.sent).toEqual([]);
	});

	it("starts a new session at the agent's own speed when a switch back leaves the speed to it", async () => {
		const first = await start({ speed: "fast" });
		await turn(first.id, { text: "your turn", harness: "opencode" });

		const back = await turn(first.id, { text: "back", harness: "claude-code", speed: null });
		expect(back.sessionId).not.toBe(first.sessionId);
		expect(back.row.speed).toBeNull();

		const next = await turn(first.id, { text: "and now?" });
		expect(next.config.filter((c) => c.startsWith("speed="))).toEqual([]);
		expect(next.row.speed).toBeNull();
	});

	it("hands off to another agent at its own speed when the follow-up names none", async () => {
		const first = await start({ speed: "fast" });
		expect(first.config).toEqual(["speed=fast:true"]);

		const next = await turn(first.id, { text: "your turn", harness: "opencode" });
		expect(next.config.filter((c) => c.startsWith("speed="))).toEqual([]);
		expect(next.sent).toEqual([]);
	});

	it("starts an agent the thread hasn't used at the person's default effort", async () => {
		const setDefault = (effort: string | null) =>
			pl.api("/settings/harness", {
				method: "PATCH",
				body: { harness: "claude-code", efforts: { opencode: effort } },
			});
		await setDefault("low");
		try {
			const first = await start({ effort: "high", speed: "fast" });
			const next = await turn(first.id, { text: "your turn", harness: "opencode" });
			expect(next.sent).toEqual(["effort=low"]);
			expect(next.row).toEqual({ effort: "low", speed: null });
		} finally {
			await setDefault(null);
		}
	});

	it.each([
		{ session: "its own session", fresh: false },
		{ session: "a new session", fresh: true },
	])("switches back in $session to what the agent last had in the thread", async ({ fresh }) => {
		const first = await start({ model: "claude-opus-5-5", effort: "high", speed: "fast" });
		const away = await turn(first.id, {
			text: "your turn",
			harness: "opencode",
			effort: "low",
			speed: "ultrafast",
		});
		expect(away.row).toEqual({ effort: "low", speed: "ultrafast" });
		agentHolds(first.sessionId, "fast", "off");

		const back = await turn(first.id, {
			text: "and back",
			harness: "claude-code",
			...(fresh ? { fresh } : {}),
		});
		expect(back.sessionId === first.sessionId).toBe(!fresh);
		expect(back.model).toBe("claude-opus-5-5");
		expect(back.sent).toEqual(["effort=high", "fast=fast"]);
		expect(back.row).toEqual({ effort: "high", speed: "fast" });
	});
});

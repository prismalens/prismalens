// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A follow-up whose run ends before its prompt, while the session is still opening, is stored
// with the person's words as not delivered.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 }); // one answered turn and one failed open (#1154)

const STEP_MS = 30_000;
const pl = new ScenarioApp();

beforeAll(async () => {
	// Says one line and calls no tool, so the first turn ends answered.
	const session = join(pl.workspace, "says-done.json");
	writeFileSync(session, JSON.stringify({ turns: [[{ say: "Done." }]], followUp: [{ say: "Done." }] }));
	installFakeAgent(join(pl.workspace, "harness-bin"), { session, stateDir: pl.fakeState });
	await pl.boot();
	// Titles off: the thread namer opens its own session beside turn 1 (#1435).
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
}, 60_000);

afterEach(() => setFakeOpenError(null, pl.fakeState));

afterAll(async () => {
	await pl.dispose();
});

type Thread = Investigation & { liveTurn?: string | null };
const thread = (id: string) => pl.api<Thread>(threadPath(id));
const settled = (t: Thread) => !["pending", "running"].includes(t.status) && !t.liveTurn;

/** The thread's events as the database holds them. */
async function stored(id: string): Promise<CanonicalEvent[]> {
	const rows = await (await pl.prisma()).investigationEvent.findMany({
		where: { investigationId: id },
		orderBy: { seq: "asc" },
	});
	return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

/** The loads and resumes the fake agent was asked for. */
function reopens(): string[] {
	const file = join(pl.fakeState, "opens.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => (JSON.parse(l) as { method: string }).method)
		.filter((m) => m !== "session/new");
}

/** A thread with one answered turn, and how many events it holds. */
async function answeredThread(): Promise<{ id: string; before: number }> {
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "hello", harness: "claude-code" },
	});
	const first = await eventually(() => thread(id), settled, "turn 1", STEP_MS);
	expect([first.status, first.error ?? null]).toEqual(["completed", null]);
	return { id, before: (await stored(id)).length };
}

async function followUp(id: string, text: string): Promise<void> {
	const res = await pl.fetchAs("POST", `${threadPath(id)}/messages`, { text });
	expect(res.status).toBe(202);
}

/** What the database gained after turn 1: the message rows, turn inputs and errors. */
async function gained(id: string, before: number) {
	const events = (await stored(id)).slice(before);
	return {
		events,
		rows: events.flatMap((e) =>
			e.kind === "operator_message" ? [{ text: e.text, delivered: e.delivered, origin: e.origin }] : [],
		),
		inputs: events.filter((e) => e.kind === "turn_input"),
		errors: events.flatMap((e) => (e.kind === "error" ? [e.message] : [])),
		order: events.flatMap((e) => (e.kind === "operator_message" || e.kind === "error" ? [e.kind] : [])),
	};
}

const row = (text: string) => ({ text, delivered: false, origin: { kind: "person" } });

describe("a follow-up whose run ends while its session opens", () => {
	it("stores the message once, not delivered, before the cancellation, when the person presses Stop", async () => {
		const { id, before } = await answeredThread();
		const opened = reopens().length;
		setFakeOpenError("hang", pl.fakeState);
		await followUp(id, "Why the pool? STOP-5512");
		// The agent has the reopen and has not answered it: the opening is under way.
		await eventually(async () => reopens().length, (n) => n === opened + 1, "the session opening", STEP_MS);
		expect((await gained(id, before)).inputs).toEqual([]);

		const stop = await pl.fetchAs("POST", `${threadPath(id)}/cancel`, {});
		expect(stop.ok).toBe(true);
		await eventually(() => thread(id), settled, "the stopped follow-up", STEP_MS);

		const after = await gained(id, before);
		expect(after.errors).toEqual(["investigation cancelled"]);
		expect(after.inputs).toEqual([]);
		expect(after.rows).toEqual([row("Why the pool? STOP-5512")]);
		expect(after.order).toEqual(["operator_message", "error"]);
	});

	it("stores the message, not delivered, before the error, when the agent errors while opening", async () => {
		const { id, before } = await answeredThread();
		const opened = reopens().length;
		setFakeOpenError({ code: -32603, message: "the session store is locked" }, pl.fakeState);
		await followUp(id, "Why the pool? ERR-7730");
		await eventually(async () => reopens().length, (n) => n > opened, "the session opening", STEP_MS);
		await eventually(
			async () => ({ t: await thread(id), errors: (await gained(id, before)).errors.length }),
			(r) => settled(r.t) && r.errors > 0,
			"the failed follow-up",
			STEP_MS,
		);

		const after = await gained(id, before);
		expect(after.errors.at(-1)).toContain("the session store is locked");
		expect(after.inputs).toEqual([]);
		// A retry may store the row again: every one is the same, and the last comes before the last error.
		expect(after.rows.at(-1)).toEqual(row("Why the pool? ERR-7730"));
		expect(after.rows).toEqual(after.rows.map(() => row("Why the pool? ERR-7730")));
		expect(after.order.slice(-2)).toEqual(["operator_message", "error"]);
	});
});

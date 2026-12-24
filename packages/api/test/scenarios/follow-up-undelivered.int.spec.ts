// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A follow-up whose run ends before its prompt, while the session is still opening, is stored
// with the person's words as not delivered. So is one PrismaLens was killed or quit during.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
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

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as { port: number };
	await new Promise<void>((done) => server.close(() => done()));
	return port;
}

/**
 * PrismaLens on the same workspace as a process of its own, so it can be killed with no
 * shutdown hook running. Its agents die with it. The package's `test` script builds `dist`.
 */
async function killableApp(): Promise<() => Promise<void>> {
	const port = await freePort();
	const child = spawn(process.execPath, [resolve("dist/src/main.js")], {
		env: { ...process.env, PRISMALENS_PORT: String(port) },
		stdio: "ignore",
		detached: process.platform !== "win32",
	});
	pl.url = `http://127.0.0.1:${port}`;
	await eventually(
		async () => (await pl.fetchAs("PATCH", "/settings/harness", {}).catch(() => null))?.status ?? 0,
		(status) => status === 200,
		"the second process to listen",
		STEP_MS,
	);
	return async () => {
		const exited = new Promise<void>((done) => child.once("exit", () => done()));
		if (process.platform === "win32")
			execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
		else process.kill(-(child.pid as number), "SIGKILL");
		await exited;
	};
}

/** The prompts the fake agent took, one JSON line each. */
function prompts(): string[] {
	const file = join(pl.fakeState, "prompts.jsonl");
	return existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean) : [];
}

type Cut = { id: string; before: number; opened: number; prompted: number };

/** A follow-up is sent and PrismaLens goes away while its session opens. */
async function cutWhileOpening(text: string, how: "killed" | "quit"): Promise<Cut> {
	const { id, before } = await answeredThread();
	const opened = reopens().length;
	const prompted = prompts().length;
	// It ran long enough that the next start does not read as a boot loop (#981).
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	let kill: (() => Promise<void>) | null = null;
	if (how === "killed") {
		await pl.stop();
		kill = await killableApp();
	}
	setFakeOpenError("hang", pl.fakeState);
	await followUp(id, text);
	await eventually(async () => reopens().length, (n) => n === opened + 1, "the session opening", STEP_MS);
	if (kill) await kill();
	else await pl.stop();
	expect(prompts()).toHaveLength(prompted);
	return { id, before, opened, prompted };
}

/** Starts PrismaLens again and lets the recovery run without its catch-up wait (#981). */
async function startAgain(id: string): Promise<void> {
	await pl.boot();
	await (await pl.prisma()).job.updateMany({
		where: { investigationId: id, status: "pending" },
		data: { runAt: new Date() },
	});
	await pl.tick();
}

const recovered = (id: string) =>
	eventually(() => thread(id), settled, "the recovery to settle", STEP_MS);

type Message = Extract<CanonicalEvent, { kind: "operator_message" }>;
const messages = (events: CanonicalEvent[]) =>
	events.filter((e): e is Message => e.kind === "operator_message");

/** The stored messages that hold `text` as the person's words. */
const personSaid = (events: CanonicalEvent[], text: string) =>
	messages(events).filter(
		(m) =>
			(m.text === text && m.origin?.kind === "person") ||
			m.parts?.some((p) => p.text === text && p.origin.kind === "person"),
	);

describe("a follow-up PrismaLens went away during, before its prompt", () => {
	it.each(["killed", "quit"] as const)(
		"keeps the person's words as theirs and gives them to the agent when PrismaLens was %s",
		async (how) => {
			const text = `Why the pool? ${how.toUpperCase()}-4471`;
			const cut = await cutWhileOpening(text, how);
			setFakeOpenError(null, pl.fakeState);
			await startAgain(cut.id);
			await recovered(cut.id);

			const events = (await stored(cut.id)).slice(cut.before);
			expect(prompts().slice(cut.prompted).join("\n")).toContain(text);
			expect(personSaid(events, text).length).toBeGreaterThanOrEqual(1);
		},
	);

	/** The recovery's own open ended without a prompt: the message is still the person's, and unsent. */
	async function keptUnsent(cut: Cut, text: string) {
		const events = (await stored(cut.id)).slice(cut.before);
		expect(prompts()).toHaveLength(cut.prompted);
		const rows = messages(events).filter((m) => m.text.includes(text));
		expect(rows.length).toBeGreaterThanOrEqual(1);
		expect(rows.length).toBeLessThanOrEqual(reopens().length - cut.opened);
		expect(rows.map((m) => ({ text: m.text, delivered: m.delivered, origin: m.origin }))).toEqual(
			rows.map(() => ({ text, delivered: false, origin: { kind: "person" } })),
		);
	}

	it("keeps the person's words, not delivered, when the recovery's open errors", async () => {
		const text = "Why the pool? REERR-9012";
		const cut = await cutWhileOpening(text, "killed");
		setFakeOpenError({ code: -32603, message: "the session store is locked" }, pl.fakeState);
		await startAgain(cut.id);
		await recovered(cut.id);
		await keptUnsent(cut, text);
	});

	it("keeps the person's words, not delivered, when the person stops the recovery while it opens", async () => {
		const text = "Why the pool? RESTOP-3380";
		const cut = await cutWhileOpening(text, "killed");
		await startAgain(cut.id);
		await eventually(async () => reopens().length, (n) => n >= cut.opened + 2, "the recovery's opening", STEP_MS);
		expect((await pl.fetchAs("POST", `${threadPath(cut.id)}/cancel`, {})).ok).toBe(true);
		await recovered(cut.id);
		await keptUnsent(cut, text);
	});
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A waiting message that reaches an agent at work, without stopping its turn. */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ThreadLine } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const steering = (on: boolean) => setFakeCapability("steering", on, pl.fakeState);

beforeAll(async () => {
	steering(true);
	const bin = join(pl.fakeState, "codex-bin");
	mkdirSync(bin, { recursive: true });
	installFakeAgent(bin, { binaries: ["codex-acp", "codex"], stateDir: pl.fakeState });
	vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllEnvs();
}, 120_000);

const made: string[] = [];
const word = () => {
	const key = `w-${randomUUID().slice(0, 8)}`;
	made.push(key);
	return key;
};
const release = (...keys: string[]) => {
	for (const key of keys) releaseRun(key, pl.fakeState);
};
afterEach(() => {
	release(...made.splice(0));
	steering(true);
	setFakeCapability("steerNoTurn", false, pl.fakeState);
	setFakeCapability("steerSilent", false, pl.fakeState);
});

function textsIn(file: string, key: string): string[] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, file), "utf8");
	} catch {
		return [];
	}
	return raw
		.split("\n")
		.filter(Boolean)
		.map((l) => (JSON.parse(l) as { prompt: { text?: string }[] }).prompt.map((p) => p.text ?? "").join(""))
		.filter((t) => t.includes(key));
}
const prompts = (key: string) => textsIn("prompts.jsonl", key);
const steers = (key: string) => textsIn("steers.jsonl", key);
const got = (what: () => string[], label: string) =>
	eventually(async () => what().length, (n) => n > 0, `the agent to get ${label}`, 20_000);
const quiet = () => new Promise((r) => setTimeout(r, 1_500));

const status = async (id: string) => (await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).status;
const becomes = (id: string, want: string) =>
	eventually(() => status(id), (s) => s === want, `thread ${id} to be ${want}`, 20_000);
const lineOf = (id: string) => pl.api<ThreadLine>(`${threadPath(id)}/line`);
const rows = async (id: string) => (await lineOf(id)).messages.map((m) => [m.text, m.why.code, m.can]);
const say = (id: string, text: string) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const press = (id: string, messageId: string) =>
	pl.api(`${threadPath(id)}/messages/${messageId}/now`, { method: "POST", body: {} });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
type Stored = { kind: string; seq: number; text?: string; messageId?: string; midTurn?: true };
const eventsOf = async (id: string) => (await pl.api<{ events: Stored[] }>(`${threadPath(id)}/events?limit=200`)).events;
const said = async (id: string) =>
	(await eventsOf(id)).flatMap((e) =>
		(e.kind === "operator_message" || e.kind === "agent_step") && e.text ? [[e.text, !!e.midTurn] as const] : [],
	);

/** A thread whose agent runs a command until `key` is released. */
async function working(harness = "claude-code", session = "queue-steer") {
	const key = word();
	const text = `Look at the pool fake-session:${session} ${key}`;
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, harness, accessLevel: "full-access" },
	});
	await got(() => prompts(key), key);
	await eventually(() => eventsOf(id), (es) => es.some((e) => e.kind === "agent_step"), "the command to run", 20_000);
	return { id, key, text };
}

describe.each(["claude-code", "codex"])("A message sent while %s works", (harness) => {
	it("reaches it at its next step, in the same turn and as the person wrote it", async () => {
		const t = await working(harness);
		const key = word();
		await say(t.id, `also ${key}`);
		await got(() => steers(key), key);

		expect(steers(key)).toEqual([`also ${key}`]);
		expect(await rows(t.id)).toEqual([[`also ${key}`, "next_step", ["send_now"]]]);

		release(t.key);
		await becomes(t.id, "completed");

		expect(await said(t.id)).toEqual([
			[t.text, false],
			[`also ${key}`, true],
			["Done.", false],
		]);
		expect(prompts(key)).toEqual([]);
		expect(await rows(t.id)).toEqual([]);
	});

	it("goes back to the line when a Stop comes before it was read, and waits there", async () => {
		const t = await working(harness);
		const key = word();
		await say(t.id, `also ${key}`);
		await got(() => steers(key), key);
		await stop(t.id);
		await becomes(t.id, "cancelled");
		await quiet();

		expect((await rows(t.id)).map(([text, why]) => [text, why])).toEqual([[`also ${key}`, "paused"]]);
		expect(await said(t.id)).toEqual([[t.text, false]]);
		expect(prompts(key)).toEqual([]);
	});

	it("is its own turn at once when Send now is pressed before it was read", async () => {
		const t = await working(harness);
		const key = word();
		const { messageId } = await say(t.id, `also ${key}`);
		await got(() => steers(key), key);
		await press(t.id, messageId);
		await got(() => prompts(key), key);

		release(key);
		await becomes(t.id, "completed");
		expect(prompts(key)).toEqual([`also ${key}`]);
		expect(await said(t.id)).toEqual([
			[t.text, false],
			[`also ${key}`, false],
			["Working on it.Done again.", false],
		]);
	});
});

describe("An agent that takes messages while it works", () => {
	it("gets them one at a time, each once and in the order of the line", async () => {
		const t = await working("claude-code", "queue-steer-two");
		const [a, b] = [word(), word()];
		await say(t.id, `first ${a}`);
		await say(t.id, `second ${b}`);
		await got(() => steers(a), a);
		await quiet();

		expect(steers(b)).toEqual([]);
		expect((await rows(t.id)).map(([text]) => text)).toEqual([`first ${a}`, `second ${b}`]);

		release(t.key);
		await becomes(t.id, "completed");
		expect([steers(a), steers(b)]).toEqual([[`first ${a}`], [`second ${b}`]]);
		expect([prompts(a), prompts(b)]).toEqual([[], []]);
		expect(await said(t.id)).toEqual([
			[t.text, false],
			[`first ${a}`, true],
			[`second ${b}`, true],
			["Done.", false],
		]);
	});

	it("gets a slash command as its own turn, and nothing behind it sooner", async () => {
		const t = await working();
		const [a, b] = [word(), word()];
		await say(t.id, `/review ${a}`);
		await say(t.id, `after ${b}`);
		await quiet();
		expect([steers(a), steers(b)]).toEqual([[], []]);
		expect((await rows(t.id)).map(([text, why]) => [text, why])).toEqual([
			[`/review ${a}`, "no_steer"],
			[`after ${b}`, "behind"],
		]);

		release(t.key);
		await got(() => prompts(a), a);
		expect(prompts(a)).toEqual([`/review ${a}`]);
	});

	it.each(["withdrawn", "opened for editing", "moved behind it"])(
		"gets the next message in the same turn once the slash command before it is %s",
		async (how) => {
			const t = await working();
			const [a, b] = [word(), word()];
			const { messageId } = await say(t.id, `/review ${a}`);
			await say(t.id, `after ${b}`);
			await quiet();
			expect(steers(b)).toEqual([]);

			const at = `${threadPath(t.id)}/messages/${messageId}`;
			if (how === "withdrawn") await pl.api(at, { method: "DELETE" });
			else if (how === "moved behind it") await pl.api(`${at}/place`, { method: "PUT", body: { before: null } });
			else await pl.api(`${at}/edit`, { method: "POST", body: { replaces: null } });
			await got(() => steers(b), b);
			expect([steers(a), steers(b)]).toEqual([[], [`after ${b}`]]);
		},
	);

	it("stops at once, and counts as given a message the agent never said it took", async () => {
		setFakeCapability("steerSilent", true, pl.fakeState);
		const t = await working();
		const key = word();
		await say(t.id, `also ${key}`);
		await got(() => steers(key), key);
		await stop(t.id);
		await becomes(t.id, "cancelled");

		expect(await rows(t.id)).toEqual([]);
		expect(await said(t.id)).toEqual([
			[t.text, false],
			[`also ${key}`, true],
		]);
		expect(prompts(key)).toEqual([]);
	});

	it("gets a message as its own turn when it has no turn to put it in", async () => {
		setFakeCapability("steerNoTurn", true, pl.fakeState);
		const t = await working();
		const key = word();
		await say(t.id, `also ${key}`);
		await got(() => steers(key), key);
		release(t.key);
		await got(() => prompts(key), key);
		release(key);
		await becomes(t.id, "completed");

		expect(prompts(key)).toEqual([`also ${key}`]);
		expect((await said(t.id)).map(([, mid]) => mid)).toEqual([false, false, false, false]);
	});

	it("keeps what it had not read through a restart of PrismaLens", async () => {
		const t = await working();
		const key = word();
		await say(t.id, `also ${key}`);
		await got(() => steers(key), key);
		await pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: false } });
		await pl.stop();
		await pl.boot();

		const line = await eventually(() => lineOf(t.id), (l) => l.messages.length > 0, "the message to wait", 20_000);
		expect(line.messages.map((m) => m.text)).toEqual([`also ${key}`]);
		expect((await said(t.id)).map(([text]) => text)).not.toContain(`also ${key}`);
	});
});

describe("An agent that takes messages between turns", () => {
	it("gets one sent while it works as the next turn", async () => {
		steering(false);
		const t = await working();
		const key = word();
		await say(t.id, `also ${key}`);
		await quiet();
		expect(steers(key)).toEqual([]);

		release(t.key);
		await got(() => prompts(key), key);
		expect(prompts(key)).toEqual([`also ${key}`]);
	});
});

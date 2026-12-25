// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A held line: what joins it, what passes it, and what ends the hold. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });
const resumesAfterRestart = (on: boolean) =>
	pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });

beforeAll(async () => {
	// Copilot takes no message while it works, so sending one now stops its turn.
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["copilot"], session: "success", stateDir: pl.fakeState });
	await pl.boot();
	await preview(true);
}, 120_000);

afterAll(async () => {
	await pl.dispose();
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
afterEach(() => release(...made.splice(0)));

function sent(...keys: string[]): string[][] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw
		.split("\n")
		.filter(Boolean)
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
}
const gets = (keys: string[], expected: string[][]) =>
	eventually(
		async () => sent(...keys),
		(s) => s.length >= expected.length,
		`the agent to get ${expected.length} messages`,
		20_000,
	).then((s) => expect(s).toEqual(expected));

const quiet = () => new Promise((r) => setTimeout(r, 1_500));
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 20_000);

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const say = (id: string, text: string) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const resume = (id: string) => pl.api(`/threads/${id}/scheduled/resume`, { method: "POST", body: {} });

async function held(session = "queue-held", harness = "opencode") {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness },
	});
	await gets([key], [[key]]);
	return { id, key };
}

/** A held thread with two messages waiting. */
async function lined(session?: string, harness?: string) {
	const t = await held(session, harness);
	const [a, b] = [word(), word()];
	await say(t.id, `first ${a}`);
	await say(t.id, `second ${b}`);
	return { ...t, a, b, texts: [`first ${a}`, `second ${b}`] };
}

async function stopped(harness?: string) {
	const t = await lined(undefined, harness);
	await stop(t.id);
	await becomes(t.id, "cancelled");
	return t;
}

async function answered(method: string, path: string, body?: unknown) {
	const res = await pl.fetchAs(method, path, body);
	const json = (await res.json()) as { code?: string; message?: string };
	return [res.status, json.code, json.message];
}

type Held = Line & { paused: { cause: string; since: string } | null };
const holdOf = async (id: string) => (await pl.api<Held>(`${threadPath(id)}/line`)).paused;
const now = (id: string, text: string) => pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "now" } });
const sendNow = async (id: string, text: string) => {
	const found = (await lineOf(id)).messages.find((m) => m.text === text);
	await pl.api(`${threadPath(id)}/messages/${found?.messageId}/now`, { method: "POST", body: {} });
};
const continues = async (id: string) =>
	pl.api(`/threads/${id}/scheduled/resume`, { method: "POST", body: { since: (await holdOf(id))?.since } });
/** A message from another thread or a connected app. */
async function from(id: string, kind: "thread" | "app", text: string) {
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
	await dispatch.sendMessage(id, { text, origin: { kind, id: "someone", name: "Someone" } }, "queue");
}

describe("a held line", () => {
	it.each([
		["a Stop", "stop", undefined],
		["a failed run", "failed_run", "queue-refused"],
	])("takes a person's, a thread's and an app's message at the bottom after %s, until Continue", async (_name, cause, session) => {
		const t = await lined(session);
		if (cause === "stop") await stop(t.id);
		else release(t.key);
		await becomes(t.id, cause === "stop" ? "cancelled" : "failed");
		await quiet();
		const [p, r, a] = [word(), word(), word()];
		release(t.a, t.b, p, r, a);

		await say(t.id, `person ${p}`);
		await from(t.id, "thread", `thread ${r}`);
		await from(t.id, "app", `app ${a}`);
		await quiet();

		expect((await holdOf(t.id))?.cause).toBe(cause);
		expect(await waiting(t.id)).toEqual([...t.texts, `person ${p}`, `thread ${r}`, `app ${a}`]);
		expect(sent(t.a, t.b, p, r, a)).toEqual([]);
		await continues(t.id);
		await gets([t.a, t.b, p, r, a], [[t.a], [t.b], [p], [r], [a]]);
		await becomes(t.id, "completed");
		expect(await holdOf(t.id)).toBeNull();
	});
});

describe("sending now past a hold", () => {
	it.each(["a new message", "a waiting row"])("runs %s alone, and the thread still reads held", async (how) => {
		const t = await stopped();
		const c = word();
		release(t.a, t.b);

		if (how === "a new message") await now(t.id, `direct ${c}`);
		else {
			await say(t.id, `direct ${c}`);
			await sendNow(t.id, `direct ${c}`);
		}
		await gets([t.a, t.b, c], [[c]]);
		release(c);
		await becomes(t.id, "completed");
		await quiet();

		expect(sent(t.a, t.b, c)).toEqual([[c]]);
		expect((await holdOf(t.id))?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual(t.texts);
	});

	it("stops the first one's turn for the second, and sends neither again", async () => {
		const t = await stopped("copilot");

		await sendNow(t.id, t.texts[1] as string);
		await gets([t.a, t.b], [[t.b]]);
		// The first turn is not released: only a cut lets the second one go.
		await sendNow(t.id, t.texts[0] as string);
		await gets([t.a, t.b], [[t.b], [t.a]]);
		release(t.a);
		await becomes(t.id, "completed");
		await quiet();

		expect(sent(t.a, t.b)).toEqual([[t.b], [t.a]]);
		expect((await holdOf(t.id))?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([]);
	});

	it("stays held after a Stop during that turn", async () => {
		const t = await stopped();
		const c = word();
		await now(t.id, `direct ${c}`);
		await gets([t.a, t.b, c], [[c]]);
		release(t.a, t.b);

		await stop(t.id);
		await becomes(t.id, "cancelled");
		await quiet();

		expect(sent(t.a, t.b, c)).toEqual([[c]]);
		expect((await holdOf(t.id))?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual(t.texts);
	});
});

describe("a hold on nothing", () => {
	async function empty() {
		const t = await held();
		await stop(t.id);
		await becomes(t.id, "cancelled");
		expect((await holdOf(t.id))?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([]);
		return t;
	}

	it("ends with a person's ordinary message, which starts a turn", async () => {
		const t = await empty();
		const c = word();

		await say(t.id, `go on ${c}`);

		await gets([c], [[c]]);
		expect(await holdOf(t.id)).toBeNull();
	});

	it("keeps a message from a thread waiting", async () => {
		const t = await empty();
		const c = word();
		release(c);

		await from(t.id, "thread", `go on ${c}`);
		await quiet();

		expect(sent(c)).toEqual([]);
		expect((await holdOf(t.id))?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([`go on ${c}`]);
	});
});

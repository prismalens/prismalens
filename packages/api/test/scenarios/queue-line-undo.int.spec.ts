// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Undo of a withdrawn message, and how a person's Retry or Resume lifts a pause. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, prismaPairingStore } from "@prismalens/auth";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });
const resumesAfterRestart = (on: boolean) =>
	pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });

beforeAll(async () => {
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

function prompts(): string[] {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}
const sent = (...keys: string[]): string[][] =>
	prompts()
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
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
const say = async (id: string, text: string) =>
	(await pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } }))
		.messageId;
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const withdraw = (id: string, messageId: string) =>
	pl.api<Record<string, unknown>>(`${threadPath(id)}/messages/${messageId}`, { method: "DELETE" });
const restore = (id: string, messageId: string) =>
	pl.api<Record<string, unknown>>(`${threadPath(id)}/messages/${messageId}/restore`, { method: "POST", body: {} });

async function held(session = "queue-held") {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness: "opencode" },
	});
	await gets([key], [[key]]);
	return { id, key };
}

/** A held thread with three messages waiting. */
async function lined(session?: string) {
	const t = await held(session);
	const [a, b, c] = [word(), word(), word()];
	const texts = [`first ${a}`, `second ${b}`, `third ${c}`];
	const ids: string[] = [];
	for (const text of texts) ids.push(await say(t.id, text));
	return { ...t, a, b, c, texts, ids: ids as [string, string, string] };
}

describe("Undo of a withdrawn message", () => {
	it("says how long it lasts, and puts the message back in its old place", async () => {
		const t = await lined();

		expect(await withdraw(t.id, t.ids[1])).toEqual({ state: "withdrawn", undoMs: 8000 });
		expect(await waiting(t.id)).toEqual([t.texts[0], t.texts[2]]);
		expect(await restore(t.id, t.ids[1])).toEqual({ state: "queued" });

		expect(await waiting(t.id)).toEqual(t.texts);
		release(t.a, t.b, t.c, t.key);
		await gets([t.a, t.b, t.c], [[t.a], [t.b], [t.c]]);
		await becomes(t.id, "completed");
	});

	it("is refused in words once the time is up, and nothing is sent", async () => {
		const t = await lined();
		await withdraw(t.id, t.ids[1]);
		await new Promise((r) => setTimeout(r, 9_000));

		const res = await pl.fetchAs("POST", `${threadPath(t.id)}/messages/${t.ids[1]}/restore`, {});
		const body = (await res.json()) as { code?: string; message?: string };

		expect([res.status, body.code, body.message]).toEqual([
			409,
			"UNDO_ENDED",
			"It was withdrawn too long ago to undo. Send it again.",
		]);
		release(t.a, t.c, t.key);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(t.a, t.b, t.c)).toEqual([[t.a], [t.c]]);
	});

	it("starts an idle thread that isn't paused on the restored message", async () => {
		const t = await held();
		const a = word();
		const messageId = await say(t.id, `first ${a}`);
		await withdraw(t.id, messageId);
		release(t.key);
		await becomes(t.id, "completed");
		release(a);

		await restore(t.id, messageId);

		await gets([a], [[a]]);
		await becomes(t.id, "completed");
	});

	it("leaves a paused thread paused", async () => {
		const t = await lined();
		await stop(t.id);
		await becomes(t.id, "cancelled");
		await withdraw(t.id, t.ids[1]);

		await restore(t.id, t.ids[1]);
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual(t.texts);
		expect(sent(t.a, t.b, t.c)).toEqual([]);
	});

	it("is refused to a device that may only read", async () => {
		const t = await lined();
		await withdraw(t.id, t.ids[1]);
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
			label: "phone",
			scopes: ["investigate:read"] as never,
		});
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "phone" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";

		const res = await fetch(`${pl.url}/api${threadPath(t.id)}/messages/${t.ids[1]}/restore`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url, cookie },
			body: "{}",
		});

		expect(res.status).toBe(403);
		expect(await waiting(t.id)).toEqual([t.texts[0], t.texts[2]]);
	});

	it("isn't offered for a message only the run held", async () => {
		await preview(false);
		try {
			const t = await held();
			const a = word();
			const messageId = await say(t.id, `first ${a}`);

			expect(await withdraw(t.id, messageId)).toEqual({ state: "withdrawn" });
		} finally {
			await preview(true);
		}
	});
});

/** What the failure box's Retry and the thread list's card send. */
const pressed = (id: string, text: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/messages`, { text, mode: "queue", retry: true });
const press = async (id: string, text: string) => expect((await pressed(id, text)).status).toBe(202);

describe("lifting a pause", () => {
	it("a person's new message after a failed run waits at the bottom, until Continue", async () => {
		const t = await lined("queue-refused");
		release(t.key);
		await becomes(t.id, "failed");
		await quiet();
		expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
		const later = word();
		release(t.a, t.b, t.c, later);

		await say(t.id, `later ${later}`);
		await quiet();

		expect(sent(t.a, t.b, t.c, later)).toEqual([]);
		expect(await waiting(t.id)).toEqual([...t.texts, `later ${later}`]);
		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: {} });
		await gets([t.a, t.b, t.c, later], [[t.a], [t.b], [t.c], [later]]);
		await becomes(t.id, "completed");
		expect((await lineOf(t.id)).paused).toBeNull();
	});

	it("Retry after a refused first message sends that message again, and then the line goes on", async () => {
		const t = await lined("queue-refused");
		release(t.key);
		await becomes(t.id, "failed");
		await quiet();
		expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
		const retry = word();
		release(t.a, t.b, t.c, retry);

		await press(t.id, `Try that again. ${retry}`);

		// No sign it was read: the thread's first message goes once more, not the Retry words.
		await gets([t.key, t.a, t.b, t.c, retry], [[t.key], [t.key], [t.a], [t.b], [t.c]]);
		await becomes(t.id, "completed");
		expect((await lineOf(t.id)).paused).toBeNull();
	});

	it("Retry runs on a thread a person stopped, and the Stop stays a Stop", async () => {
		const t = await lined("queue-refused-later");
		await pl.api(`${threadPath(t.id)}/cancel`, { method: "POST" });
		await becomes(t.id, "cancelled");
		const broken = word();
		await pl.api(`${threadPath(t.id)}/messages`, { method: "POST", body: { text: `Break this ${broken}`, mode: "now" } });
		await becomes(t.id, "failed");
		await quiet();
		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		const retry = word();
		release(t.a, t.b, t.c, retry);

		await press(t.id, `Try that again. ${retry}`);

		// The failed turn answered nothing, so its own message goes once more, not the Retry words.
		await gets([broken], [[broken], [broken]]);
		await quiet();
		expect((await row(t.id)).status).toBe("failed");
		expect(sent(broken, retry)).toEqual([[broken], [broken]]);
		expect(sent(t.a, t.b, t.c)).toEqual([]);
		expect(await waiting(t.id)).toEqual(t.texts);
		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
	});

	it("Retry on a running thread is refused with 409, and nothing is stored", async () => {
		const t = await lined("queue-held");
		const retry = word();
		release(retry);

		const res = await pressed(t.id, `Try that again. ${retry}`);

		expect([res.status, ((await res.json()) as { message?: string }).message]).toEqual([409, "It is already running again."]);
		expect(await waiting(t.id)).toEqual(t.texts);
		release(t.a, t.b, t.c, t.key);
		await becomes(t.id, "completed");
		await quiet();
		expect(sent(retry)).toEqual([]);
	});

	it("a Retry that fails again leaves the line held by the failed run, with every waiting message in place", async () => {
		const t = await lined("queue-refused-again");
		release(t.key);
		await becomes(t.id, "failed");
		await quiet();
		const retry = word();
		release(t.a, t.b, t.c, retry);

		await press(t.id, `Try that again. ${retry}`);

		await gets([t.key, retry], [[t.key], [t.key]]);
		await becomes(t.id, "failed");
		await quiet();
		expect(sent(t.a, t.b, t.c)).toEqual([]);
		expect(await waiting(t.id)).toEqual(t.texts);
		expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
	});

	it("a person's Resume of a turn cut by a restart sends the waiting messages after that turn", async () => {
		await resumesAfterRestart(false);
		try {
			const t = await lined();
			await pl.stop();
			await pl.boot();
			await (await pl.sessions()).process(new Date());
			await eventually(async () => (await lineOf(t.id)).paused, (p) => p !== null, "the pause", 20_000);
			await quiet();
			expect(sent(t.a, t.b, t.c)).toEqual([]);
			expect((await row(t.id)).status).toBe("failed");
			expect((await lineOf(t.id)).paused?.cause).toBe("failed_run");
			const before = prompts().length;
			const { cutTurnId } = await row(t.id);
			release(t.a, t.b, t.c, t.key);

			await pl.api(`${threadPath(t.id)}/resume`, { method: "POST", body: { turnId: cutTurnId } });

			await gets([t.a, t.b, t.c], [[t.a], [t.b], [t.c]]);
			await becomes(t.id, "completed");
			await quiet();
			expect(sent(t.a, t.b, t.c)).toEqual([[t.a], [t.b], [t.c]]);
			expect(await waiting(t.id)).toEqual([]);
			// The cut turn went first: a prompt of its own, carrying none of the waiting words.
			expect([t.a, t.b, t.c].filter((k) => prompts()[before]?.includes(k))).toEqual([]);
			expect(prompts()).toHaveLength(before + 4);
		} finally {
			await resumesAfterRestart(true);
		}
	});
});

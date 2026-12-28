// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A client that opens a thread's stream and the change stream and never reads them delays no Stop. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const FLOOD_BYTES = 640 * 16_384;
const pl = new ScenarioApp();
const sockets: Socket[] = [];
/** The server's side of each request a stalled client made, by the name it sent. */
const answers = new Map<string, ServerResponse>();

beforeAll(async () => {
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { threadTitles: { enabled: false } } });
	pl.running().http.server.prependListener("request", (req, res) => {
		const name = req.headers["x-stalled"];
		if (typeof name === "string") answers.set(name, res);
	});
}, 120_000);

afterAll(async () => {
	for (const socket of sockets) socket.destroy();
	await pl.dispose();
}, 120_000);

const lines = (file: string) => {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
};
const row = async (id: string) => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });

/** Asks for a stream and never reads a byte of it. */
async function stall(name: string, path: string) {
	const { port } = new URL(pl.url);
	const socket = connect(Number(port), "127.0.0.1");
	sockets.push(socket);
	socket.pause();
	socket.write(
		`GET /api${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${pl.url}\r\nCookie: ${pl.cookieHeader}\r\nX-Stalled: ${name}\r\n\r\n`,
	);
	return eventually(
		async () => answers.get(name),
		(res) => res?.headersSent === true,
		`the ${name} stream to open`,
		10_000,
	) as Promise<ServerResponse>;
}

/** A running thread whose agent has yet to write its output. */
async function running() {
	const word = `flood-${randomUUID().slice(0, 8)}`;
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `fake-session:flood ${word}`, harness: "opencode" },
	});
	const prompt = await eventually(
		async () => lines("prompts.jsonl").find((l) => l.includes(word)),
		(l) => !!l,
		"the agent to get the prompt",
		30_000,
	);
	const { sessionId } = JSON.parse(prompt as string) as { sessionId: string };
	return { id: threadId, word, session: sessionId };
}

/** Until the last of the flood's calls but one is stored; the last is stored with its turn's end. */
const written = (id: string) =>
	eventually(
		async () => {
			const db = await pl.prisma();
			const events = await db.threadEvent.findMany({ where: { threadId: id }, orderBy: { seq: "desc" }, take: 3 });
			return {
				reached: await db.threadEvent.count({ where: { threadId: id, event: { contains: "toolu_flood_639" } } }),
				count: await db.threadEvent.count({ where: { threadId: id } }),
				last: events.map((e) => e.event.slice(0, 200)),
				thread: (await row(id)).status,
			};
		},
		(at) => at.reached > 0,
		"the agent to have written its output",
		60_000,
	);

const cancels = (session: string) =>
	lines("cancels.jsonl").filter((l) => (JSON.parse(l) as { sessionId: string }).sessionId === session).length;

/** Stop from another client: how long until the run has ended, and that it was never claimed early. */
async function stop(t: { id: string; session: string }) {
	expect(cancels(t.session)).toBe(0);
	const from = performance.now();
	const answer = await pl.api<{ status: string }>(`${threadPath(t.id)}/cancel`, { method: "POST" });
	expect(answer.status === "cancelled" && cancels(t.session) === 0).toBe(false);
	await eventually(
		async () => (await row(t.id)).status,
		(s) => s === "cancelled",
		"the run to end",
		10_000,
	);
	const ms = performance.now() - from;
	expect(cancels(t.session) > 0).toBe(true);
	return ms;
}

describe("a stalled client", () => {
	it("Given the thread's stream and the change stream are never read, When another client stops the run, Then it ends promptly and what waits for the stalled client stays bounded", async () => {
		const { Logger } = await import("../../src/host/logger/index.js");
		const alone = await running();
		releaseRun(alone.word, pl.fakeState);
		await written(alone.id);
		const aloneMs = await stop(alone);

		const held = await running();
		const warned = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const thread = await stall("thread", `${threadPath(held.id)}/stream?v=2`);
		const changes = await stall("changes", "/live/changes");
		const rss = process.memoryUsage().rss;
		releaseRun(held.word, pl.fakeState);
		await written(held.id);
		// The volume is real: what was stored for the stream is more than the socket takes.
		const stored = (
			await (await pl.prisma()).threadEvent.findMany({ where: { threadId: held.id }, select: { event: true } })
		).reduce((sum, e) => sum + e.event.length, 0);
		expect(stored).toBeGreaterThan(FLOOD_BYTES);
		// The lagging client was dropped while the run still went: what was queued for it is gone.
		expect(warned.mock.calls).toContainEqual([
			`Dropped a lagging SSE subscriber for thread ${held.id} — it resumes from its cursor`,
		]);
		const waiting = thread.writableLength;
		const heldMs = await stop(held);

		console.info(
			`stalled-stream: stop ${aloneMs.toFixed(0)} ms alone, ${heldMs.toFixed(0)} ms stalled; ` +
				`waiting for the stalled client: thread ${waiting} then ${thread.writableLength} B, changes ${changes.writableLength} B, ` +
				`of ${stored} B stored; rss ${(rss / 2 ** 20).toFixed(0)} -> ${(process.memoryUsage().rss / 2 ** 20).toFixed(0)} MiB`,
		);
		expect(heldMs).toBeLessThan(5_000);
		expect(thread.writableLength).toBeLessThan(FLOOD_BYTES / 4);
		expect(thread.writableLength).toBeLessThanOrEqual(waiting);
		expect(changes.writableLength).toBeLessThan(65_536);
	});
});

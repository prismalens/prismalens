// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { createPairingLink, DEVICE_SCOPES, prismaPairingStore } from "@prismalens/auth";
import type { CanonicalEvent, PendingAsk } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 320 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
/** A value only the host types, unique to this run, so any copy of it in an answer is a leak. */
const token = `synthetic-host-token-${randomUUID()}`;
/** A phone: paired to view and answer, without `admin:access`. */
let device: string;
/** The echo session says its whole prompt back, so the page's words land in the transcript. */
let pageId: string;
/** The secret session asks for a token, then prints it in prose, a tool's output and stderr. */
let secretId: string;
let pageStream: Stream;
let secretStream: Stream;
/** Both threads' jobs as they were queued: an answer replaces a thread's job with its own. */
let queued: { investigationId: string | null; payload: string }[];

interface Stream {
	status: number;
	text: string;
	done: boolean;
}
// An SSE frame ends at a blank line; a read can stop inside the done frame.
const DONE_FRAME = /"type":"done"[^\n]*\n\n/;

const asDevice = (path: string, signal?: AbortSignal) =>
	fetch(`${pl.url}/api${path}`, {
		headers: { origin: pl.url, cookie: device },
		...(signal ? { signal } : {}),
	});

/** A 200's body as the phone reads it; a refusal throws, so it never passes for a clean answer. */
async function read(path: string): Promise<string> {
	const res = await asDevice(path);
	const text = await res.text();
	if (res.status !== 200) throw new Error(`GET ${path} → ${res.status}: ${text}`);
	return text;
}

/**
 * Reads the run's live stream until its whole done frame. A read error propagates, and a
 * refusal or a deadline leaves `done` false, so a partial stream never passes for a whole one.
 */
async function readStream(id: string, ms: number): Promise<Stream> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), ms);
	let text = "";
	let status = 0;
	try {
		const res = await asDevice(`${threadPath(id)}/stream`, stop.signal);
		status = res.status;
		if (!res.ok || !res.body) return { status, text, done: false };
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			text += decoder.decode(value, { stream: true });
			if (DONE_FRAME.test(text)) return { status, text, done: true };
		}
		return { status, text, done: false };
	} catch (e) {
		if (stop.signal.aborted) return { status, text, done: false };
		throw e;
	} finally {
		clearTimeout(timer);
	}
}

async function pairPhone(): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "phone",
		scopes: DEVICE_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] ?? "";
}

/** A helper thread as the empty Scheduled prompts page starts one. */
async function helper(text: string): Promise<string> {
	const started = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text, place: "schedules" },
	});
	return started.investigationId;
}

const jobs = async () =>
	(await pl.prisma()).job.findMany({
		where: { investigationId: { in: [pageId, secretId] } },
		select: { investigationId: true, payload: true },
	});

const ended = (id: string) =>
	eventually(
		() => pl.investigation(id),
		(i) => !["pending", "running"].includes(i.status),
		"the helper's run to finish",
		30_000,
	);

beforeAll(async () => {
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
	device = await pairPhone();

	pageId = await helper("fake-session:echo How do I add a schedule here?");
	pageStream = await readStream(pageId, 30_000);
	await ended(pageId);

	secretId = await helper("fake-session:secret Read the books API");
	const ask = await eventually(
		async () =>
			(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(secretId)}/events?limit=200`)).events
				.flatMap((e): PendingAsk[] => (e.kind === "ask_opened" ? [e.ask] : []))
				.find((a) => a.kind === "secret"),
		(found) => found !== undefined,
		"the helper's secret ask",
		30_000,
	);
	await ended(secretId);
	queued = await jobs();
	const given = await pl.fetchAs("POST", `${threadPath(secretId)}/secrets/${ask?.askId}`, { value: token });
	if (given.status !== 200) throw new Error(`the host's answer → ${given.status}`);
	// The first turn's stream may still be what a reader gets, so this waits for the one that spoke.
	secretStream = await eventually(
		() => readStream(secretId, 30_000),
		(s) => s.done && s.text.includes("the token is"),
		"the stream of the turn that prints the token",
		60_000,
	);
	await eventually(
		() => read(`${threadPath(secretId)}/events?limit=200`),
		(text) => text.includes("Done with"),
		"the printing turn on the record",
		30_000,
	);
	await ended(secretId);
}, 180_000);
afterAll(async () => {
	await pl.dispose();
});

describe("A helper thread started from the empty Scheduled prompts page (#1020, OBJ-001)", () => {
	it("Given a paired device reading the threads, Then they carry the page's words and a placeholder, and never the host's token", async () => {
		const page = await read(`${threadPath(pageId)}/events?limit=200`);
		expect(page).toContain("How do I add a schedule here?");
		expect(page).toContain("from Settings, Scheduled prompts in PrismaLens, which has no schedules yet");
		expect(page).toContain("only the host machine adds one, with New schedule on that page");
		expect(page).not.toContain(token);

		const replay = await read(`${threadPath(secretId)}/events?limit=200`);
		expect(replay).toContain("the token is [redacted]");
		expect(replay).not.toContain(token);
		expect(await read(threadPath(pageId))).not.toContain(token);
		expect(await read(threadPath(secretId))).not.toContain(token);
		const feed = await read("/threads/feed?limit=100");
		expect(feed).toContain(pageId);
		expect(feed).toContain(secretId);
		expect(feed).not.toContain(token);
	});

	it("Then each live stream, read to its end, never carries the token", () => {
		expect({ status: pageStream.status, done: pageStream.done }).toEqual({ status: 200, done: true });
		expect(pageStream.text).not.toContain(token);
		expect({ status: secretStream.status, done: secretStream.done }).toEqual({ status: 200, done: true });
		expect(secretStream.text).toContain("the token is [redacted]");
		expect(secretStream.text).not.toContain(token);
	});

	it("Then the export has nothing to give, and no token in its answer", async () => {
		const res = await asDevice(`${threadPath(secretId)}/report.md`);
		expect(res.status).toBe(404);
		expect(await res.text()).not.toContain(token);
	});

	it("Then the jobs the runs were queued with hold the page, not the token, and neither does the job that answered", async () => {
		const ids = [pageId, secretId].sort();
		expect(queued.map((j) => j.investigationId).sort()).toEqual(ids);
		expect(queued.map((j) => j.payload.includes('"place":"schedules"'))).toEqual([true, true]);
		expect(JSON.stringify(queued)).not.toContain(token);
		const now = await jobs();
		expect(now.map((j) => j.investigationId).sort()).toEqual(ids);
		expect(now.find((j) => j.investigationId === secretId)?.payload).toContain("BOOKS_API_TOKEN");
		expect(JSON.stringify(now)).not.toContain(token);
		const rows = await (await pl.prisma()).investigation.findMany({ where: { id: { in: ids } } });
		expect(rows.map((r) => r.helperPlace)).toEqual(["schedules", "schedules"]);
	});
});

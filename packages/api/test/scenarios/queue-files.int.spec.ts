// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message with files sent while the agent works, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ThreadLine } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { png } from "./support/pictures.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const cap = (name: Parameters<typeof setFakeCapability>[0], on: boolean) => setFakeCapability(name, on, pl.fakeState);
const installed = (binaries: string[], session = "success") =>
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries, session, stateDir: pl.fakeState, mcp: true });

beforeAll(async () => {
	// Its modes are read when a session opens, before any prompt names a script.
	installed(["codex-acp"], "codex");
	installed(["codex"]);
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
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

type Block = { type: string; text?: string; name?: string };
type Wire = { prompt: Block[] };
function wired(file: string): Block[][] {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => (JSON.parse(l) as Wire).prompt);
	} catch {
		return [];
	}
}
const carrying = (file: string, key: string) => wired(file).filter((p) => p.some((b) => b.text?.includes(key)));
const got = (what: () => unknown[], label: string) =>
	eventually(async () => what().length, (n) => n >= 1, `the agent to get ${label}`, 20_000);
const quiet = (ms = 2_000) => new Promise((r) => setTimeout(r, ms));
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);
const lineOf = (id: string) => pl.api<ThreadLine>(`${threadPath(id)}/line`);
const lineWhen = (id: string, what: (l: ThreadLine) => boolean, label: string) =>
	eventually(() => lineOf(id), what, label, 30_000);
const post = (id: string, body: Record<string, unknown>) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", ...body } });
const pressNow = (id: string, messageId: string) =>
	pl.api(`${threadPath(id)}/messages/${messageId}/now`, { method: "POST", body: {} });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
type Stored = { kind: string; text?: string; message?: string; midTurn?: boolean; attachments?: unknown[] };
const eventsOf = async (id: string) => (await pl.api<{ events: Stored[] }>(`${threadPath(id)}/events?limit=200`)).events;

const BYTES = {
	picture: ["chart.png", "image/png", png(31, 17)],
	bigPicture: ["big.png", "image/png", Buffer.concat([png(31, 17), Buffer.alloc(4 * 1024 * 1024)])],
	notes: ["notes.txt", "text/plain", Buffer.from("pods: 3\n")],
	pdf: ["limits.pdf", "application/pdf", Buffer.from("%PDF-1.4 limits")],
} as const;
async function upload(threadId: string, what: keyof typeof BYTES) {
	const [name, mimeType, bytes] = BYTES[what];
	const { id } = await pl.uploadFile(`/threads/${threadId}/attachments`, new File([bytes], name, { type: mimeType }));
	const size = what === "picture" || what === "bigPicture" ? { width: 31, height: 17 } : {};
	return { id, name, mimeType, size: bytes.length, ...size };
}

const AGENTS = [
	{ agent: "Claude Code", harness: "claude-code", session: "queue-steer", steering: true, handed: "steers.jsonl", program: "claude-agent-acp" },
	{ agent: "Codex", harness: "codex", session: "queue-codex", steering: true, handed: "steers.jsonl", program: "codex-acp" },
	{ agent: "OpenCode", harness: "opencode", session: "queue-opencode", steering: false, handed: "prompts.jsonl", program: "opencode" },
] as const;

describe.each(AGENTS)("a message with files while $agent works", ({ harness, session, steering, handed, program }) => {
	beforeAll(() => cap("steering", steering));
	afterEach(() => {
		cap("images", false);
		cap("noImages", false);
	});

	/** A thread whose command runs, and takes messages; the agent takes pictures unless told not. */
	async function working({ images = true } = {}) {
		cap("images", images);
		cap("noImages", !images);
		const key = word();
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness, accessLevel: "full-access" },
		});
		await got(() => carrying("prompts.jsonl", key), key);
		await lineWhen(id, (l) => l.takesNow === true, "the turn to take messages");
		return { id, key };
	}

	it("enters the running turn as one message, and lists its files before and after", async () => {
		const t = await working();
		const files = [await upload(t.id, "picture"), await upload(t.id, "notes"), await upload(t.id, "pdf")];
		const key = word();
		const { messageId } = await post(t.id, { text: `alpha ${key}`, attachments: files.map((f) => f.id) });
		expect((await lineOf(t.id)).messages.map((m) => m.now)).toEqual(["joins"]);

		await pressNow(t.id, messageId);
		await got(() => carrying(handed, key), key);
		const before = (await lineWhen(t.id, (l) => !!l.handed, "the handed row")).handed?.map((m) => m.attachments);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();

		const [parts] = carrying(handed, key);
		expect(carrying(handed, key)).toHaveLength(1);
		expect(parts?.map((p) => (p.type === "resource_link" ? `link ${p.name}` : p.type))).toEqual(["text", "image", "link limits.pdf"]);
		expect(parts?.[0]?.text).toContain("\npods: 3\n\n<<<END ATTACHMENT>>>");
		expect(before).toEqual([files]);
		expect((await eventsOf(t.id)).filter((e) => e.kind === "operator_message" && e.text === `alpha ${key}`).map((e) => [e.midTurn, e.attachments])).toEqual([
			[true, files],
		]);
	});

	it.each(["notes", "pdf", "bigPicture"] as const)("still joins with %s for an agent that takes no pictures", async (what) => {
		const t = await working({ images: false });
		const file = await upload(t.id, what);
		const key = word();

		await post(t.id, { text: `alpha ${key}`, attachments: [file.id] });

		expect((await lineOf(t.id)).messages.map((m) => m.now)).toEqual(["joins"]);
	});

	it("stops the turn for a picture when the agent takes none, and says so beforehand", async () => {
		const t = await working({ images: false });
		const file = await upload(t.id, "picture");
		const key = word();
		const { messageId } = await post(t.id, { text: `alpha ${key}`, attachments: [file.id] });
		expect((await lineOf(t.id)).messages.map((m) => m.now)).toEqual(["stops"]);

		await pressNow(t.id, messageId);
		// The command is never released: only a stop lets a next turn start, which refuses the picture.
		const errors = await eventually(
			async () => (await eventsOf(t.id)).flatMap((e) => (e.kind === "error" ? [e.message] : [])),
			(e) => e.length > 0,
			"the next turn to refuse the picture",
			20_000,
		);

		expect(errors).toEqual([`${program} can't take images`]);
		expect([carrying("steers.jsonl", key), carrying("prompts.jsonl", key)]).toEqual([[], []]);
		expect((await lineOf(t.id)).messages.map((m) => m.messageId)).toEqual([messageId]);
	});

	it("waits when it is a slash command", async () => {
		const t = await working();
		const file = await upload(t.id, "notes");

		await post(t.id, { text: "/review the diff", attachments: [file.id] });

		expect((await lineOf(t.id)).messages.map((m) => m.now)).toEqual(["waits"]);
	});

	it("goes back to the line when its file can't be read, and the turn goes on", async () => {
		const t = await working();
		const file = await upload(t.id, "picture");
		const key = word();
		const { messageId } = await post(t.id, { text: `alpha ${key}`, attachments: [file.id] });
		const { attachmentsDir } = await import("../../src/modules/investigations/attachments.service.js");
		rmSync(join(attachmentsDir(), file.id));

		await pressNow(t.id, messageId);
		await quiet(3_000);

		const line = await lineOf(t.id);
		expect([line.messages.map((m) => m.messageId), line.handed, (await row(t.id)).status]).toEqual([[messageId], undefined, "running"]);
		expect([carrying("steers.jsonl", key), carrying("prompts.jsonl", key)]).toEqual([[], []]);
	});

	it("goes in order when two have files", async () => {
		const t = await working();
		const [a, b] = [word(), word()];
		for (const key of [a, b]) {
			const { messageId } = await post(t.id, { text: `with ${key}`, attachments: [(await upload(t.id, "notes")).id] });
			await pressNow(t.id, messageId);
			await got(() => carrying(handed, key), key);
		}

		const order = wired(handed).map((p) => p[0]?.text ?? "").filter((t) => t.includes(a) || t.includes(b));
		expect(order.map((t) => (t.includes(a) ? "first" : "second"))).toEqual(["first", "second"]);
	});
});

describe("a Stop after OpenCode took a message with files", () => {
	beforeAll(() => cap("steering", false));

	it("leaves the kept row, with its files", async () => {
		const start = word();
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-opencode ${start}`, harness: "opencode", accessLevel: "full-access" },
		});
		await got(() => carrying("prompts.jsonl", start), start);
		await lineWhen(id, (l) => l.takesNow === true, "the turn to take messages");
		const file = await upload(id, "picture");
		const key = word();
		const { messageId } = await post(id, { text: `alpha ${key}`, attachments: [file.id] });
		await pressNow(id, messageId);
		await got(() => carrying("prompts.jsonl", key), key);
		await quiet(500);

		await stop(id);
		await becomes(id, "cancelled");
		const line = await lineWhen(id, (l) => !!l.unsure, "the kept row");

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.can, u.attachments])).toEqual([[messageId, "kept", ["send_now"], [file]]]);
	});
});

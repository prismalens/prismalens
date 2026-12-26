// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message whose turn ended with no sign the agent read it, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, prismaPairingStore } from "@prismalens/auth";
import type { ThreadFeed } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const { thread, call } = threadKit(pl);
const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });
const resumesAfterRestart = (on: boolean) =>
	pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });

beforeAll(async () => {
	// Copilot takes no message while it works, so a stopped one may not have been read.
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["copilot"], session: "success", stateDir: pl.fakeState, mcp: true });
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
const carrying = (key: string) => prompts().filter((p) => p.includes(key));
const arrives = (key: string, times = 1) =>
	eventually(
		async () => carrying(key).length,
		(n) => n >= times,
		`the agent to get ${key} ${times} times`,
		20_000,
	);

const quiet = () => new Promise((r) => setTimeout(r, 2_000));
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);

type Unsure = {
	messageId: string;
	text: string;
	label: string | null;
	origin: unknown;
	at: string;
	handedAt: string;
	attachments: { id: string; name: string }[];
	why: { code: string; text: string };
	can: string[];
};
type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string; at?: string }[]; unsure?: Unsure[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const unsure = async (id: string) => (await lineOf(id)).unsure;
const rows = (id: string, count = 1) =>
	eventually(async () => (await unsure(id)) ?? [], (u) => u.length >= count, `${count} unsure rows`, 20_000);
const post = (id: string, body: Record<string, unknown>) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", ...body } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
const press = async (id: string, messageId: string, what: "again" | "dismiss") => {
	const res = await pl.fetchAs("POST", `${threadPath(id)}/messages/${messageId}/${what}`, {});
	return { status: res.status, body: (await res.json()) as { code?: string; messageId?: string; state?: string } };
};
type Stored = { kind: string; text?: string; delivered?: boolean; messageId?: string; message?: string };
const eventsOf = async (id: string) => (await pl.api<{ events: Stored[] }>(`${threadPath(id)}/events?limit=200`)).events;

async function start(session = "queue-outcomes", harness = "opencode") {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness },
	});
	await arrives(key);
	return { id, key };
}
/** A thread whose first turn has ended. */
async function idle(harness?: string) {
	const t = await start(undefined, harness);
	release(t.key);
	await becomes(t.id, "completed");
	return t;
}
const idOf = async (id: string, text: string) =>
	(await eventsOf(id)).find((e) => e.kind === "operator_message" && e.text === text)?.messageId as string;
/** The turn is over, however it went: one with no words ends "failed", one with words "completed". */
const over = (id: string) =>
	eventually(async () => (await row(id)).status, (s) => s !== "running" && s !== "pending", `thread ${id} to end`, 30_000);
/** A message typed while the first turn runs, handed over when it ends; or one that starts an idle thread. */
async function handed(how: "waiting" | "starting", text: string, extras: Record<string, unknown> = {}, harness?: string) {
	const t = how === "waiting" ? await start(undefined, harness) : await idle(harness);
	const key = word();
	const full = `${text} ${key}`;
	await post(t.id, { text: full, ...extras });
	if (how === "waiting") release(t.key);
	await arrives(key);
	const messageId = await idOf(t.id, full);
	return { id: t.id, key, text: full, messageId };
}

const why = (code: string, reason: string) => ({ code, text: `May not have been read: ${reason}` });
const NO_SIGN = why("no_sign", "the turn ended without a sign it was read");
const STOPPED = why("stopped", "you stopped it");
const KEPT = { code: "kept", text: "Goes with your next message" };
const unsureRow = (m: { messageId: string; text: string }, why: { code: string; text: string }) => ({
	messageId: m.messageId,
	text: m.text,
	label: null,
	origin: { kind: "person" },
	at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
	handedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
	attachments: [],
	quotes: [],
	references: [],
	why,
	can: ["send_again", "dismiss"],
});

describe.each(["waiting", "starting"] as const)("a %s message whose turn shows no sign it was read", (how) => {
	it("stays, saying the turn ended without a sign, when the agent ends saying nothing", async () => {
		const m = await handed(how, "QUIET-END");
		await becomes(m.id, "failed");

		expect(await rows(m.id)).toEqual([unsureRow(m, NO_SIGN)]);
	});

	it("stays, saying you stopped it, when stopped before any output", async () => {
		const m = await handed(how, "QUIET-HOLD", {}, "copilot");
		await stop(m.id);
		await becomes(m.id, "cancelled");

		expect(await rows(m.id)).toEqual([unsureRow(m, STOPPED)]);
	});

	it("says OpenCode kept it, when OpenCode is stopped before any output", async () => {
		const m = await handed(how, "QUIET-HOLD");
		await stop(m.id);
		await becomes(m.id, "cancelled");

		expect(await rows(m.id)).toEqual([{ ...unsureRow(m, KEPT), can: ["send_now"] }]);
	});

	it("stays, saying the turn ended without a sign, when the agent's process exits", async () => {
		const m = await handed(how, "QUIET-EXIT");
		release(m.key);
		// PrismaLens restarts the agent three times with a note about the turn, then gives up.
		await arrives(m.key, 4);
		await becomes(m.id, "failed");
		await quiet();

		expect(await rows(m.id)).toEqual([unsureRow(m, NO_SIGN)]);
		expect(carrying(m.key).map((p) => p.includes("[From PrismaLens, not the user]"))).toEqual([false, true, true, true]);
	});
});

describe("any sign the agent read it", () => {
	it.each(["WORD", "THOUGHT", "TOOL"])("leaves no row: %s, then the turn ends", async (sign) => {
		const m = await handed("waiting", `${sign}-END`);
		await over(m.id);
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
	});

	it.each(["WORD", "THOUGHT", "TOOL"])("leaves no row: %s, then a stop", async (sign) => {
		const m = await handed("waiting", `${sign}-HOLD`);
		await quiet();
		await stop(m.id);
		await becomes(m.id, "cancelled");
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
	});

	it.each(["WORD", "THOUGHT", "TOOL"])("leaves no row: %s, then the turn fails", async (sign) => {
		const m = await handed("waiting", `${sign}-FAIL`);
		await becomes(m.id, "failed");
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
	});

	it("leaves no row for a slash command that ends normally saying nothing", async () => {
		const m = await handed("starting", "/review QUIET");
		await becomes(m.id, "completed");
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
	});

	it("leaves a row for a slash command that is stopped", async () => {
		const m = await handed("starting", "/review HOLD", {}, "copilot");
		await stop(m.id);
		await becomes(m.id, "cancelled");

		expect(await rows(m.id)).toEqual([unsureRow(m, STOPPED)]);
	});
});

const QUOTE = { source: { threadId: randomUUID(), kind: "transcript" }, text: "PL-quoted-line" };

/** A thread with a row whose message carries a file and a quote; the agent answers it the next time. */
async function withRow() {
	const t = await idle();
	const file = await pl.upload(`/threads/${t.id}/attachments`, "pods: 3\n", "outcome-notes");
	const key = word();
	const text = `REFUSED-QUIET ${key}`;
	await post(t.id, { text, attachments: [file.id], quotes: [QUOTE] });
	await arrives(key);
	await becomes(t.id, "failed");
	const [unread] = await rows(t.id);
	return { id: t.id, key, text, messageId: unread.messageId, unread };
}
const carriesAll = (prompt: string) => [prompt.includes("outcome-notes.txt"), prompt.includes("PL-quoted-line")];

describe("Send again", () => {
	it("on an idle thread sends one copy, with its file and quote, and takes the row away", async () => {
		const m = await withRow();
		expect(m.unread.attachments.map((a) => a.name)).toEqual(["outcome-notes.txt"]);

		const first = await press(m.id, m.messageId, "again");
		await arrives(m.key, 2);
		await quiet();

		expect([first.status, typeof first.body.messageId, first.body.messageId !== m.messageId]).toEqual([200, "string", true]);
		expect(carrying(m.key)).toHaveLength(2);
		expect(carriesAll(carrying(m.key)[1])).toEqual([true, true]);
		expect(await unsure(m.id)).toBeUndefined();
		const second = await press(m.id, m.messageId, "again");
		expect([second.status, second.body.code]).toEqual([409, "ALREADY_SETTLED"]);
	});

	it("on a working thread puts the copy first, with its original writing time, and it goes before what waited", async () => {
		const m = await withRow();
		const busy = word();
		await post(m.id, { text: `WORD-HOLD ${busy}` });
		await arrives(busy);
		const later = word();
		await post(m.id, { text: `later ${later}` });

		const pressed = await press(m.id, m.messageId, "again");

		const line = await lineOf(m.id);
		expect(line.messages.map((x) => x.text)).toEqual([m.text, `later ${later}`]);
		expect([line.messages[0].messageId, line.messages[0].at]).toEqual([pressed.body.messageId, m.unread.at]);
		expect(line.unsure).toBeUndefined();
		release(busy);
		await arrives(later);
		await arrives(m.key, 2);
		const order = prompts().filter((p) => p.includes(later) || p.includes(m.key));
		expect(order.map((p) => (p.includes(m.key) ? "copy" : "later"))).toEqual(["copy", "copy", "later"]);
		expect(carriesAll(order[1])).toEqual([true, true]);
	});

	it("on a held thread sends the copy alone and leaves the rest held", async () => {
		const m = await withRow();
		const busy = word();
		await post(m.id, { text: `WORD-HOLD ${busy}` });
		await arrives(busy);
		const [b, c] = [word(), word()];
		await post(m.id, { text: `second ${b}` });
		await post(m.id, { text: `third ${c}` });
		await quiet();
		await stop(m.id);
		await becomes(m.id, "cancelled");
		expect((await lineOf(m.id)).paused?.cause).toBe("stop");

		await press(m.id, m.messageId, "again");
		await arrives(m.key, 2);
		await becomes(m.id, "completed");
		await quiet();

		expect(carrying(m.key)).toHaveLength(2);
		expect([carrying(b), carrying(c)]).toEqual([[], []]);
		const line = await lineOf(m.id);
		expect(line.messages.map((x) => x.text)).toEqual([`second ${b}`, `third ${c}`]);
		expect(line.paused?.cause).toBe("stop");
	});

	it("pressed twice at once sends one copy", async () => {
		const m = await withRow();

		const both = await Promise.all([press(m.id, m.messageId, "again"), press(m.id, m.messageId, "again")]);
		await arrives(m.key, 2);
		await quiet();
		await quiet();

		expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(both.find((r) => r.status === 409)?.body.code).toBe("ALREADY_SETTLED");
		expect(carrying(m.key)).toHaveLength(2);
	});
});

describe("Dismiss", () => {
	it("sends nothing, takes the row away and keeps the message in the conversation", async () => {
		const m = await handed("starting", "QUIET-END");
		await becomes(m.id, "failed");
		await rows(m.id);

		const first = await press(m.id, m.messageId, "dismiss");
		await quiet();

		expect([first.status, first.body]).toEqual([200, { state: "dismissed" }]);
		expect(await unsure(m.id)).toBeUndefined();
		expect(carrying(m.key)).toHaveLength(1);
		expect((await eventsOf(m.id)).filter((e) => e.kind === "operator_message" && e.text === m.text)).toHaveLength(1);
		const second = await press(m.id, m.messageId, "dismiss");
		expect([second.status, second.body.code]).toEqual([409, "ALREADY_SETTLED"]);
	});

	it("is listed with the preview off too", async () => {
		const m = await handed("starting", "QUIET-END");
		await becomes(m.id, "failed");
		await rows(m.id);
		await preview(false);
		try {
			expect((await rows(m.id)).map((u) => u.messageId)).toEqual([m.messageId]);
		} finally {
			await preview(true);
		}
	});
});

describe("a device that may only read", () => {
	it("is refused Send again and Dismiss, and the row stays", async () => {
		const m = await handed("starting", "QUIET-END");
		await becomes(m.id, "failed");
		await rows(m.id);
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

		const statuses: number[] = [];
		for (const what of ["again", "dismiss"])
			statuses.push(
				(
					await fetch(`${pl.url}/api${threadPath(m.id)}/messages/${m.messageId}/${what}`, {
						method: "POST",
						headers: { "content-type": "application/json", origin: pl.url, cookie },
						body: "{}",
					})
				).status,
			);
		await quiet();

		expect(statuses).toEqual([403, 403]);
		expect((await rows(m.id)).map((u) => u.messageId)).toEqual([m.messageId]);
		expect(carrying(m.key)).toHaveLength(1);
	});
});

describe("Retry on a failed turn", () => {
	it("sends the message's own text once more when the agent never answered it", async () => {
		const m = await handed("starting", "REFUSED-QUIET");
		await becomes(m.id, "failed");
		await rows(m.id);
		const retry = word();

		await post(m.id, { text: `Try that again. ${retry}`, retry: true });
		await arrives(m.key, 2);
		await becomes(m.id, "completed");
		await quiet();

		expect(carrying(m.key)).toHaveLength(2);
		expect(carrying(retry)).toEqual([]);
	});

	it("sends Try that again when the agent had answered in the failed turn", async () => {
		const m = await handed("starting", "WORD-FAIL");
		await becomes(m.id, "failed");
		const retry = word();

		await post(m.id, { text: `Try that again. ${retry}`, retry: true });
		await arrives(retry);
		await becomes(m.id, "completed");
		await quiet();

		expect(carrying(retry)).toHaveLength(1);
		expect(carrying(m.key)).toHaveLength(1);
	});
});

/** Stop and start PrismaLens with a handed-over message's turn held; it ran long enough not to read as a boot loop. */
async function restartMidTurn() {
	const m = await handed("waiting", "QUIET-HOLD");
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot();
	return m;
}
async function pullIn(id: string) {
	const db = await pl.prisma();
	await db.job.updateMany({ where: { investigationId: id, status: "pending" }, data: { runAt: new Date() } });
	await pl.tick();
}

describe("a restart that cuts the turn", () => {
	it("leaves no row once the turn has resumed by itself", async () => {
		const m = await restartMidTurn();
		release(m.key);
		await pullIn(m.id);
		await becomes(m.id, "completed");
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
	});

	it("leaves a row saying PrismaLens restarted when it cannot resume, and Resume clears it", async () => {
		await resumesAfterRestart(false);
		try {
			const m = await restartMidTurn();
			expect(await rows(m.id)).toEqual([unsureRow(m, why("restarted", "PrismaLens restarted"))]);
			const cut = (await pl.api<{ cut: { turnId: string } }>(`${threadPath(m.id)}`)).cut;
			release(m.key);

			await pl.api(`${threadPath(m.id)}/resume`, { method: "POST", body: { turnId: cut.turnId } });
			await becomes(m.id, "completed");
			await quiet();

			expect(await unsure(m.id)).toBeUndefined();
		} finally {
			await resumesAfterRestart(true);
		}
	});
});

/** Past the wake's next attempt, so one pass resumes it. */
async function fire(id: string) {
	const session = (await pl.api<{ session: { limit?: { nextAttemptAt?: string } } }>(`${threadPath(id)}`)).session;
	const at = Date.parse(session.limit?.nextAttemptAt as string);
	await (await pl.sessions()).process(new Date(at + 60_000));
}

describe("a usage limit that cuts the turn before any sign", () => {
	it("still sends a handed-over message once by its own resume, with no row", async () => {
		const t = await start("queue-limit");
		const key = word();
		await post(t.id, { text: `From the queue ${key}` });
		await arrives(key);
		await pl.stopRecorded(t.id, 30_000);
		expect(await unsure(t.id)).toBeUndefined();

		await fire(t.id);
		await arrives(key, 2);
		await becomes(t.id, "completed");
		await quiet();

		expect(carrying(key)).toHaveLength(2);
		expect(await unsure(t.id)).toBeUndefined();
	});

	it("still sends a message that started an idle thread once by its own resume, with no row", async () => {
		const t = await start("queue-limit");
		await becomes(t.id, "completed");
		const key = word();
		await post(t.id, { text: `From the queue ${key}` });
		await arrives(key);
		await eventually(
			() => pl.investigation(t.id),
			(i) => (i as { endReason?: string }).endReason === "limited",
			"the turn to meet the limit",
			20_000,
		);
		await pl.stopRecorded(t.id, 30_000);
		expect(await unsure(t.id)).toBeUndefined();

		await fire(t.id);
		await arrives(key, 2);
		await becomes(t.id, "completed");
		await quiet();

		expect(carrying(key)).toHaveLength(2);
		expect(await unsure(t.id)).toBeUndefined();
	});
});

describe("a message the agent refuses before it is sent", () => {
	it("leaves no row, and the conversation says not delivered", async () => {
		const t = await idle();
		const key = word();
		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		await pl.boot();
		setFakeOpenError({ code: -32603, message: "the session could not be opened" }, pl.fakeState);
		try {
			await post(t.id, { text: `QUIET-END ${key}` });
			await eventually(
				() => eventsOf(t.id),
				(evs) => evs.some((e) => e.kind === "error" && e.message === "the session could not be opened"),
				"the refusal",
				20_000,
			);
			await quiet();
		} finally {
			setFakeOpenError(null, pl.fakeState);
		}

		expect(carrying(key)).toEqual([]);
		expect(await unsure(t.id)).toBeUndefined();
		expect(
			(await eventsOf(t.id)).flatMap((e) =>
				e.kind === "operator_message" && e.text?.includes(key) ? [e.delivered] : [],
			),
		).toEqual([false]);
	});
});

describe("another thread's Send now before any sign", () => {
	it("leaves the cut message a row that names that thread", async () => {
		const m = await handed("starting", "QUIET-HOLD", {}, "copilot");
		const from = await thread("Fix the login page", { accessLevel: "full-access" });
		await (await pl.prisma()).threadMessage.create({
			data: { rootId: from, fromId: m.id, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
		});
		const theirs = word();

		const answer = await call(from, "pl_thread_send", { to: m.id, text: `WORD-END ${theirs}`, mode: "steer", requestId: randomUUID() });
		expect(answer.isError, answer.text).toBe(false);
		await arrives(theirs);
		await quiet();

		const [cut] = await rows(m.id);
		expect([cut.messageId, cut.why.code]).toEqual([m.messageId, "stopped"]);
		expect(cut.why.text).toBe("May not have been read: Fix the login page stopped it");
	});
});

/** What the thread's line and its row in the list each say Retry sends. */
async function says(id: string) {
	const line = await pl.api<{ retrySends?: string }>(`${threadPath(id)}/line`);
	const feed = await pl.api<ThreadFeed>("/threads/feed?limit=100");
	const found: { retrySends?: string }[] = [];
	JSON.stringify(feed, (_k, v) => {
		if (v && typeof v === "object" && v.id === id && "status" in v) found.push(v);
		return v;
	});
	expect(found).toHaveLength(1);
	return [line.retrySends, found[0].retrySends];
}
const UNREAD = ["unread", "unread"];
const NOTHING = [undefined, undefined];
/** Presses Retry and answers which of these words the next prompt carries. */
async function retried(id: string, ...keys: string[]) {
	const before = prompts().length;
	const again = word();
	await post(id, { text: `Try that again. ${again}`, retry: true });
	const next = await eventually(
		async () => prompts()[before],
		(p) => p !== undefined,
		"the agent to get what Retry sends",
		20_000,
	);
	return [again, ...keys].map((k) => next.includes(k));
}
/** Retry sent "Try that again.", not the message. */
const TRY_AGAIN = [true, false];
/** Retry sent the message, not "Try that again.". */
const THE_MESSAGE = [false, true];

/** A message whose turn has failed; a process that exits is restarted three times first. */
async function failedOn(how: "waiting" | "starting", text: string) {
	const m = await handed(how, text);
	if (text === "QUIET-EXIT" || text === "SPOKE-DIES") {
		release(m.key);
		await arrives(m.key, 4);
	}
	// A tool's turn ends completed; every other way here fails.
	if (text === "TOOL-END") await over(m.id);
	else await becomes(m.id, "failed");
	await quiet();
	return m;
}

describe("Retry says what it sends", () => {
	it.each([
		["waiting", "QUIET-END"],
		["starting", "QUIET-END"],
		["starting", "QUIET-EXIT"],
		["starting", "REFUSED-QUIET"],
	] as const)("says it sends a %s message with no sign (%s) again, and does", async (how, text) => {
		const m = await failedOn(how, text);

		expect(await says(m.id)).toEqual(UNREAD);
		expect(await retried(m.id, m.key)).toEqual(THE_MESSAGE);
	});

	it.each([
		["waiting", "WORD-FAIL"],
		["starting", "WORD-FAIL"],
		["starting", "THOUGHT-FAIL"],
		["starting", "TOOL-FAIL"],
		["starting", "THOUGHT-END"],
		["starting", "TOOL-END"],
		["starting", "SPOKE-DIES"],
	] as const)("never sends a %s message again after a sign (%s)", async (how, text) => {
		const m = await failedOn(how, text);

		expect(await says(m.id)).toEqual(NOTHING);
		expect(await retried(m.id, m.key)).toEqual(TRY_AGAIN);
	});

	it("never sends a message again that was answered before PrismaLens restarted, when the resumed turn says nothing", async () => {
		const m = await handed("waiting", "SPOKE-RESTART");
		await quiet();
		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		await pl.boot();
		await pullIn(m.id);
		await arrives(m.key, 2);
		await becomes(m.id, "failed");
		await quiet();

		expect(await unsure(m.id)).toBeUndefined();
		expect(await says(m.id)).toEqual(NOTHING);
		expect(await retried(m.id, m.key)).toEqual(TRY_AGAIN);
	});

	/** Two messages typed during the first turn: the first goes and fails, the second stays in line. */
	async function withOneBehind(text: string) {
		const t = await start();
		const [key, behind] = [word(), word()];
		await post(t.id, { text: `${text} ${key}` });
		await post(t.id, { text: `later ${behind}` });
		release(t.key);
		await arrives(key);
		await becomes(t.id, "failed");
		await quiet();
		expect(carrying(behind)).toEqual([]);
		return { id: t.id, key, behind };
	}

	it("sends the unread message, not the one waiting behind it", async () => {
		const m = await withOneBehind("QUIET-END");

		expect(await says(m.id)).toEqual(UNREAD);
		expect(await retried(m.id, m.key, m.behind)).toEqual([false, true, false]);
	});

	it("sends Try that again, not the one waiting behind, after an answered message", async () => {
		const m = await withOneBehind("WORD-FAIL");

		expect(await says(m.id)).toEqual(NOTHING);
		expect(await retried(m.id, m.key, m.behind)).toEqual([true, false, false]);
	});

	it("says Try that again once the row is dismissed", async () => {
		const m = await failedOn("starting", "QUIET-END");
		await press(m.id, m.messageId, "dismiss");

		expect(await says(m.id)).toEqual(NOTHING);
		expect(await retried(m.id, m.key)).toEqual(TRY_AGAIN);
	});

	it("says Try that again once the message was sent again and answered before failing", async () => {
		const m = await failedOn("starting", "REFUSED-THEN-SPOKE");
		expect(await says(m.id)).toEqual(UNREAD);

		await press(m.id, m.messageId, "again");
		await arrives(m.key, 2);
		await becomes(m.id, "failed");
		await quiet();

		expect(await says(m.id)).toEqual(NOTHING);
		expect(await retried(m.id, m.key)).toEqual(TRY_AGAIN);
	});

	it("says nothing on a thread that was stopped, though its message is unread", async () => {
		const m = await handed("starting", "QUIET-HOLD");
		await stop(m.id);
		await becomes(m.id, "cancelled");
		await rows(m.id);

		expect(await says(m.id)).toEqual(NOTHING);
	});

	it("stores nothing when read during a limit's cut: the resume still sends once, with no row", async () => {
		const t = await start("queue-limit");
		const key = word();
		await post(t.id, { text: `From the queue ${key}` });
		await arrives(key);
		await pl.stopRecorded(t.id, 30_000);
		const stored = async () =>
			(await pl.prisma()).queueItem.findMany({ where: { investigationId: t.id }, include: { attempts: true } });
		const before = await stored();

		await says(t.id);
		await says(t.id);

		expect(await stored()).toEqual(before);
		await fire(t.id);
		await arrives(key, 2);
		await becomes(t.id, "completed");
		await quiet();
		expect(carrying(key)).toHaveLength(2);
		expect(await unsure(t.id)).toBeUndefined();
	});
});

describe("the message Retry sends again, on the line of a failed thread", () => {
	type Resends = Line & { retrySends?: string; resends?: Omit<Unsure, "can"> };
	const failedLine = (id: string) => pl.api<Resends>(`${threadPath(id)}/line`);
	const stored = async (id: string) => {
		const prisma = await pl.prisma();
		return {
			items: await prisma.queueItem.findMany({ where: { investigationId: id }, orderBy: { ordinal: "asc" } }),
			attempts: await prisma.queueAttempt.count(),
			events: await eventsOf(id),
		};
	};

	it("is named in full, and reading it changes nothing stored", async () => {
		const m = await handed("starting", "QUIET-END");
		await becomes(m.id, "failed");
		await rows(m.id);
		const before = await stored(m.id);
		expect(before.items.length).toBeGreaterThan(0);

		const first = await failedLine(m.id);
		const second = await failedLine(m.id);

		const { can: _can, ...message } = unsureRow(m, NO_SIGN);
		expect([first.retrySends, first.resends]).toEqual(["unread", message]);
		expect(second.resends).toEqual(first.resends);
		expect(await stored(m.id)).toEqual(before);
	});

	it("is absent when the failed run's Retry sends something else", async () => {
		const m = await handed("waiting", "WORD-FAIL");
		await becomes(m.id, "failed");
		await quiet();

		const line = await failedLine(m.id);

		expect([line.retrySends, "resends" in line]).toEqual([undefined, false]);
	});

	it("is absent on a stopped thread, though it has a message that may not have been read", async () => {
		const m = await handed("starting", "QUIET-HOLD");
		await stop(m.id);
		await becomes(m.id, "cancelled");
		await rows(m.id);

		const line = await failedLine(m.id);

		expect("resends" in line).toBe(false);
	});
});

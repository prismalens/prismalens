// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message that reaches Claude Code while it works, through the running app. */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadLine } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun, setFakeAgentVersion, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const { thread, call } = threadKit(pl);
const steering = (on: boolean) => setFakeCapability("steering", on, pl.fakeState);

beforeAll(async () => {
	steering(true);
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
afterEach(() => {
	release(...made.splice(0));
	steering(true);
	setFakeAgentVersion(null, pl.fakeState);
});

function jsonl<T>(file: string): T[] {
	try {
		return readFileSync(join(pl.fakeState, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as T);
	} catch {
		return [];
	}
}
type Wire = { sessionId: string; prompt: { text?: string }[] };
const textOf = (w: Wire) => w.prompt.map((p) => p.text ?? "").join("");
const prompts = (key: string) => jsonl<Wire>("prompts.jsonl").map(textOf).filter((t) => t.includes(key));
const steers = (key: string) => jsonl<Wire>("steers.jsonl").map(textOf).filter((t) => t.includes(key));
const HEADING = "[From the user. Sent while you work]";

const got = (what: () => string[], label: string, times = 1) =>
	eventually(async () => what().length, (n) => n >= times, `the agent to get ${label}`, 20_000);
const quiet = (ms = 2_000) => new Promise((r) => setTimeout(r, ms));
const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const becomes = (id: string, status: string) =>
	eventually(async () => (await row(id)).status, (s) => s === status, `thread ${id} to be ${status}`, 30_000);

const lineOf = (id: string) => pl.api<ThreadLine>(`${threadPath(id)}/line`);
const lineWhen = (id: string, what: (l: ThreadLine) => boolean, label: string) =>
	eventually(() => lineOf(id), what, label, 20_000);
const post = (id: string, body: Record<string, unknown>) =>
	pl.api<{ messageId: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", ...body } });
/** Send now, as the page does on a turn that takes messages. */
const sendNow = (id: string, text: string, body: Record<string, unknown> = {}) =>
	post(id, { text, mode: "now", keepWork: true, ...body });
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
type Stored = { kind: string; seq: number; text?: string; messageId?: string };
const eventsOf = async (id: string) => (await pl.api<{ events: Stored[] }>(`${threadPath(id)}/events?limit=200`)).events;
const shown = async (id: string, text: string) =>
	(await eventsOf(id)).filter((e) => e.kind === "operator_message" && e.text === text);

/** A thread whose command runs, and takes messages. */
async function working(session = "queue-steer", options: { takes?: boolean } = {}) {
	const key = word();
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:${session} ${key}`, harness: "claude-code", accessLevel: "full-access" },
	});
	await got(() => prompts(key), key);
	await eventually(
		async () => (await eventsOf(id)).some((e) => e.kind === "agent_step"),
		Boolean,
		"the command to run",
		20_000,
	);
	if (options.takes !== false) await lineWhen(id, (l) => l.takesNow === true, "the turn to take messages");
	return { id, key };
}

const handedRow = (messageId: string, text: string) => ({
	messageId,
	text,
	label: null,
	origin: { kind: "person" },
	at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
	handedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
	attachments: [],
	why: expect.objectContaining({ text: expect.any(String) }),
});

describe("Send now while a command runs", () => {
	it("goes into the turn under its heading, shows as handed until read, then once in the conversation", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);

		expect(steers(key)).toEqual([`${HEADING}\n${text}`]);
		const line = await lineWhen(t.id, (l) => !!l.handed, "the handed row");
		expect(line.handed).toEqual([handedRow(messageId, text)]);
		expect(line.handed?.[0].why.text).toBe("Sent, not read yet");
		expect(line.messages).toEqual([]);
		expect(await shown(t.id, text)).toEqual([]);

		release(t.key);
		await becomes(t.id, "completed");
		await quiet();

		expect((await lineOf(t.id)).handed).toBeUndefined();
		expect((await lineOf(t.id)).unsure).toBeUndefined();
		expect((await shown(t.id, text)).map((e) => e.messageId)).toEqual([messageId]);
		expect(prompts(key)).toEqual([]);
		expect((await row(t.id)).status).toBe("completed");
	});

	it("goes in by a waiting row's own button", async () => {
		const t = await working();
		const key = word();
		const { messageId } = await post(t.id, { text: `queued ${key}` });
		expect((await lineOf(t.id)).messages.map((m) => [m.now, m.nowBy])).toEqual([["joins", null]]);

		await pl.api(`${threadPath(t.id)}/messages/${messageId}/now`, { method: "POST", body: { keepWork: true } });
		await got(() => steers(key), key);

		expect(steers(key)).toEqual([`${HEADING}\nqueued ${key}`]);
	});

	it("says a pressed message goes at the next step while a file is being edited, and sends it in the next turn", async () => {
		const t = await working();
		const edit = word();
		await post(t.id, { text: `PL-EDITING ${edit}` });
		release(t.key);
		await got(() => prompts(edit), edit);
		await lineWhen(t.id, (l) => l.takesNow === true, "the turn to take messages");
		const key = word();
		await sendNow(t.id, `alpha ${key}`);
		await quiet();

		const [held] = (await lineOf(t.id)).messages;
		expect([held.text, held.why.code, held.now, held.nowBy]).toEqual([`alpha ${key}`, "next_step", "joins", { kind: "person" }]);
		expect(steers(key)).toEqual([]);

		release(edit);
		await got(() => prompts(key), key);
		expect(prompts(key)).toEqual([`alpha ${key}`]);
	});

	it("keeps a slash command waiting first, and starts the next turn with it", async () => {
		const t = await working();
		const [earlier, key] = [word(), word()];
		await post(t.id, { text: `earlier ${earlier}` });
		await sendNow(t.id, `/review ${key}`);
		await quiet();

		const line = await lineOf(t.id);
		expect(line.messages.map((m) => [m.text, m.now])).toEqual([
			[`/review ${key}`, "waits"],
			[`earlier ${earlier}`, "joins"],
		]);
		expect(steers(key)).toEqual([]);

		release(t.key);
		await got(() => prompts(earlier), earlier);
		const order = jsonl<Wire>("prompts.jsonl").map(textOf).filter((p) => p.includes(key) || p.includes(earlier));
		expect(order.map((p) => (p.includes(key) ? "command" : "earlier"))).toEqual(["command", "earlier"]);
	});

	it("stops the turn for a message with a file, and says so on its row beforehand", async () => {
		const t = await working();
		const file = await pl.upload(`/threads/${t.id}/attachments`, "pods: 3\n", "steer-notes");
		const key = word();
		await post(t.id, { text: `with a file ${key}`, attachments: [file.id] });
		expect((await lineOf(t.id)).messages.map((m) => m.now)).toEqual(["stops"]);
		const other = word();

		await post(t.id, { text: `file now ${other}`, attachments: [(await pl.upload(`/threads/${t.id}/attachments`, "a: 1\n", "more-notes")).id], mode: "now" });
		await got(() => prompts(other), other);

		expect(steers(other)).toEqual([]);
		// The command was never released: only a stop could have let the next turn start.
		expect(prompts(other)).toHaveLength(1);
	});

	it("goes in one at a time, in the order pressed", async () => {
		const t = await working();
		const [a, b] = [word(), word()];
		await sendNow(t.id, `first ${a}`);
		await sendNow(t.id, `second ${b}`);
		await got(() => steers(b), b);

		const order = jsonl<Wire>("steers.jsonl").map(textOf).filter((p) => p.includes(a) || p.includes(b));
		expect(order).toEqual([`${HEADING}\nfirst ${a}`, `${HEADING}\nsecond ${b}`]);
	});

	it("names another thread instead of the heading, on its own message only", async () => {
		const t = await working();
		const from = await thread("Sender", { accessLevel: "full-access" });
		await (await pl.prisma()).threadMessage.create({
			data: { rootId: from, fromId: t.id, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
		});
		const [mine, theirs] = [word(), word()];
		await post(t.id, { text: `mine ${mine}` });
		const answer = await call(from, "pl_thread_send", { to: t.id, text: `theirs ${theirs}`, mode: "steer", requestId: randomUUID() });
		expect(answer.isError, answer.text).toBe(false);
		await got(() => steers(theirs), theirs);
		await quiet();

		const [sent] = steers(theirs);
		expect(sent).toContain(`theirs ${theirs}`);
		expect(sent).toContain("Sender");
		expect(sent).not.toContain(HEADING);
		expect(steers(mine)).toEqual([]);
		expect(await waiting(t.id)).toEqual([`mine ${mine}`]);
	});

	it("leaves a held line held", async () => {
		const t = await working();
		const key = word();
		await post(t.id, { text: `queued ${key}` });
		await stop(t.id);
		await becomes(t.id, "cancelled");
		await quiet();

		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect([steers(key), prompts(key)]).toEqual([[], []]);
	});
});

describe("a turn that takes no message", () => {
	const claudeIs = (version?: string) =>
		installFakeAgent(join(pl.workspace, "harness-bin"), {
			binaries: ["claude"],
			session: "success",
			stateDir: pl.fakeState,
			mcp: true,
			...(version ? { version } : {}),
		});

	it("on a Claude Code older than 2.1.287 is stopped by Send now, and waits first with keepWork", async () => {
		claudeIs("2.1.286");
		try {
			const t = await working("queue-steer", { takes: false });
			const [kept, key] = [word(), word()];
			await sendNow(t.id, `kept ${kept}`);
			await quiet();
			expect((await lineOf(t.id)).takesNow).toBeUndefined();
			expect([(await row(t.id)).status, steers(kept), prompts(kept)]).toEqual(["running", [], []]);

			await post(t.id, { text: `alpha ${key}`, mode: "now" });
			await got(() => prompts(key), key);

			expect([steers(key), prompts(key)]).toEqual([[], [`alpha ${key}`]]);
		} finally {
			claudeIs();
		}
	});

	it("is not stopped by Send now with keepWork: the message waits first", async () => {
		steering(false);
		const t = await working("queue-steer", { takes: false });
		const [earlier, key] = [word(), word()];
		await post(t.id, { text: `earlier ${earlier}` });
		await sendNow(t.id, `alpha ${key}`);
		await quiet();

		expect((await lineOf(t.id)).takesNow).toBeUndefined();
		expect(await waiting(t.id)).toEqual([`alpha ${key}`, `earlier ${earlier}`]);
		expect((await row(t.id)).status).toBe("running");
		expect([steers(key), prompts(key)]).toEqual([[], []]);
	});

	it("is stopped by Send now without keepWork, as before", async () => {
		steering(false);
		const t = await working("queue-steer", { takes: false });
		const key = word();
		await post(t.id, { text: `alpha ${key}`, mode: "now" });
		await got(() => prompts(key), key);

		expect(steers(key)).toEqual([]);
		// The held command was never released: only a stop could have let the next turn start.
		expect(prompts(key)).toEqual([`alpha ${key}`]);
	});
});

describe("what became of a handed message", () => {
	it("waits again when Stop comes before it is read, starts nothing by itself, and is sent once on Continue", async () => {
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);
		await lineWhen(t.id, (l) => !!l.handed, "the handed row");

		await stop(t.id);
		await lineWhen(t.id, (l) => l.messages.length > 0, "the message to wait again");
		await becomes(t.id, "cancelled");
		await quiet(4_000);

		expect([(await row(t.id)).status, prompts(key)]).toEqual(["cancelled", []]);
		const line = await lineOf(t.id);
		expect(line.paused?.cause).toBe("stop");
		expect(line.messages.map((m) => [m.messageId, m.why.code])).toEqual([[messageId, "paused"]]);

		await pl.api(`${threadPath(t.id)}/scheduled/resume`, { method: "POST" });
		await got(() => prompts(key), key);
		await becomes(t.id, "completed");
		expect([steers(key).length, prompts(key).length]).toEqual([1, 1]);
		expect(await shown(t.id, text)).toHaveLength(1);
	});

	it("waits again, first, when Claude says it didn't use it, and is sent once", async () => {
		const t = await working();
		const [earlier, key] = [word(), word()];
		await post(t.id, { text: `earlier ${earlier}` });
		await sendNow(t.id, `PL-UNUSED ${key}`);
		await got(() => steers(key), key);
		release(t.key);
		await got(() => prompts(earlier), earlier);
		const order = jsonl<Wire>("prompts.jsonl").map(textOf).filter((p) => p.includes(key) || p.includes(earlier));
		expect(order.map((p) => (p.includes(key) ? "given back" : "earlier"))).toEqual(["given back", "earlier"]);
		expect(await shown(t.id, `PL-UNUSED ${key}`)).toHaveLength(1);
	});

	it.each([
		["the turn ends", "no_sign", "completed"],
		["the turn is stopped", "stopped", "cancelled"],
	] as const)("may not have been read when %s with no word on it, and is never sent by itself", async (how, code, status) => {
		const t = await working();
		const key = word();
		const text = `PL-NOWORD ${key}`;
		const { messageId } = await sendNow(t.id, text);
		await got(() => steers(key), key);

		if (how === "the turn ends") release(t.key);
		else await stop(t.id);
		await becomes(t.id, status);
		const line = await lineWhen(t.id, (l) => !!l.unsure, "the unsure row");
		await quiet();

		expect(line.unsure?.map((u) => [u.messageId, u.why.code, u.can])).toEqual([[messageId, code, ["send_again", "dismiss"]]]);
		expect(line.handed).toBeUndefined();
		expect([steers(key).length, prompts(key)]).toEqual([1, []]);
		expect(await shown(t.id, text)).toHaveLength(1);
	});

	it("is not sent again by the resume after a usage limit, once read", async () => {
		const t = await working("queue-steer-limit");
		const key = word();
		await sendNow(t.id, `mid-turn ${key}`);
		await got(() => steers(key), key);
		release(t.key);
		const limit = await eventually(
			async () => (await pl.api<{ session: { limit?: { nextAttemptAt?: string } } }>(threadPath(t.id))).session.limit,
			(l) => !!l?.nextAttemptAt,
			"the limit",
			30_000,
		);
		await quiet();
		const before = jsonl<Wire>("prompts.jsonl").length;

		await (await pl.sessions()).process(new Date(Date.parse(limit?.nextAttemptAt as string) + 60_000));
		await eventually(async () => jsonl<Wire>("prompts.jsonl").length, (n) => n > before, "the resume to reach the agent", 30_000);
		await becomes(t.id, "completed");

		const sent = jsonl<Wire>("prompts.jsonl").slice(before).map(textOf);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain(`mid-turn ${key}`);
		expect([steers(key).length, (await shown(t.id, `mid-turn ${key}`)).length]).toEqual([1, 1]);
	});

	it("is edited by starting a new session from the record, since it entered a turn under way", async () => {
		// A session is cut natively only on the adapter version that was checked for it.
		setFakeAgentVersion("0.109.0", pl.fakeState);
		const t = await working();
		const key = word();
		const text = `alpha ${key}`;
		await sendNow(t.id, text);
		await got(() => steers(key), key);
		release(t.key);
		await becomes(t.id, "completed");
		await quiet();
		const preview = (seq: number) =>
			pl.api<{ session: { via: string; why: string | null } }>(`${threadPath(t.id)}/rewind?seq=${seq}`);

		const mid = await preview((await shown(t.id, text))[0].seq);

		expect(mid.session).toEqual({ via: "replay", why: "the agent took it in the middle of a turn" });
	});
});

describe("an outside app's Send now", () => {
	it("never enters a turn: the message waits first and the work goes on", async () => {
		const t = await working();
		const [earlier, key] = [word(), word()];
		await post(t.id, { text: `earlier ${earlier}` });
		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;

		await dispatch.sendMessage(t.id, { text: `from the app ${key}`, origin: { kind: "app", id: "a-1", name: "Deploy bot" } }, "now");
		await quiet();

		const line = await lineOf(t.id);
		expect(line.messages.map((m) => [m.text, m.now])).toEqual([
			[`from the app ${key}`, "waits"],
			[`earlier ${earlier}`, "joins"],
		]);
		expect(line.handed).toBeUndefined();
		expect([steers(key), prompts(key)]).toEqual([[], []]);
		expect((await row(t.id)).status).toBe("running");

		release(t.key);
		await got(() => prompts(key), key);
		expect(steers(key)).toEqual([]);
	});
});

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("Stop while the session is kept open for a moved command", () => {
	it("ends the thread and leaves nothing running", async () => {
		const t = await working("queue-steer-moved");
		const [pid] = readdirSync(join(pl.fakeState, "spawned")).map((f) => Number(readFileSync(join(pl.fakeState, "spawned", f), "utf8")));
		const key = word();
		await sendNow(t.id, `alpha ${key}`);
		await got(() => steers(key), key);
		release(t.key);
		await eventually(
			async () => JSON.stringify(await eventsOf(t.id)).includes("Noted, it goes on."),
			Boolean,
			"the turn to end",
			20_000,
		);
		// Past the 10 s a session waits after its last command: this one still runs.
		await quiet(12_000);
		expect([(await row(t.id)).status, alive(pid)]).toEqual(["running", true]);

		await stop(t.id);

		await eventually(async () => (await row(t.id)).status, (s) => s !== "running" && s !== "pending", "the thread to end", 30_000);
		await eventually(async () => alive(pid), (a) => !a, "the command to be gone", 15_000);
		expect((await row(t.id)).status).toBe("cancelled");
		expect((await lineOf(t.id)).handed).toBeUndefined();
	});
});

describe("a thread's first message, no sign of reading it, across an app restart", () => {
	it("is what Retry sends again", async () => {
		const resumes = (on: boolean) => pl.api("/settings/harness", { method: "PATCH", body: { resumeAfterRestart: on } });
		await resumes(false);
		try {
			const key = word();
			const text = `Look at the pool fake-session:queue-held ${key}`;
			const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
				method: "POST",
				body: { subject: { kind: "none" }, text, harness: "opencode" },
			});
			await got(() => prompts(key), key);
			await quiet();

			await pl.stop();
			await pl.boot();
			await (await pl.sessions()).process(new Date());
			await becomes(id, "failed");
			const line = await lineOf(id);
			release(key);
			const retry = word();
			const res = await pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: `Try that again. ${retry}`, mode: "queue", retry: true });
			await got(() => prompts(key), key, 2);
			await becomes(id, "completed");

			expect(line.retrySends).toBe("unread");
			expect(res.status).toBe(202);
			expect(prompts(key)).toHaveLength(2);
			expect(prompts(key)[1]).toContain(text);
			expect(prompts(retry)).toEqual([]);
		} finally {
			await resumes(true);
		}
	});
});

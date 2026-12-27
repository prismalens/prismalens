// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a thread finds and reads other threads: real SQLite and the gateway's own address; only the
 * rows a finished turn leaves behind are written directly.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 30_000 }); // slowest test 2 s alone, over 15 s once on a fully loaded machine (#1154)

const pl = new ScenarioApp();
const { project, thread, set, events, steps, call } = threadKit(pl);

// Reads look rows up by id, so one project serves them; a test that counts a project's threads makes its own.
let shared: string;
let reader: string;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
	reader = await thread("Reader", { repositoryId: shared, status: "running" });
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const inShared = (title: string, data = {}) =>
	thread(title, { repositoryId: shared, ...data });
const read = (id: string, args: Record<string, unknown> = {}) =>
	call(reader, "pl_thread_read", { thread: id, ...args });

/** What follows a read's head: everything after its first empty line. */
const bodyOf = (text: string) => text.slice(text.indexOf("\n\n") + 2);
/** The threads a listing names, in its order, by their first 8 characters. */
const listed = (text: string) =>
	[...text.matchAll(/^- ([0-9a-f]{8}) "/gm)].map((m) => m[1]);
const cursorIn = (text: string, way: "after" | "before" | "cursor") =>
	text.match(new RegExp(`\`${way}\` "([^"]+)"`))?.[1];

const TOOL = [{ toolCallId: "t1", name: "Bash", args: { command: "ls" } }];
const NO_ANSWER = "Its last turn ended without an answer.";

describe("pl_thread_read: result", () => {
	it("Given a finished thread, Then it gives its line, its agent and model, and its last answer", async () => {
		const ended = new Date("2026-12-01T10:05:00Z");
		const done = await inShared("Answered chat", { completedAt: ended });
		await steps(done, [
			{ seq: 1, text: "Looking at the pool.", toolCalls: TOOL },
			{ seq: 2, text: "Retries hold the pool's connections." },
		]);
		const out = await read(done);
		expect(out.isError).toBe(false);
		const [head, agent, ...rest] = out.text.split("\n");
		expect(head).toMatch(
			new RegExp(
				`^${short(done)} "Answered chat" · done since 2026-12-01T10:05Z \\(\\d+ d\\) · /threads/${done}$`,
			),
		);
		expect(agent).toBe("agent: claude-code, opus");
		expect(rest).toEqual(["", "Retries hold the pool's connections."]);
	});

	it.each([
		["its id", (id: string) => id],
		["its link", (id: string) => `/threads/${id}`],
		["a whole address", (id: string) => `http://localhost:3000/threads/${id}?tab=changes`],
		["its first 8 characters", (id: string) => short(id).toUpperCase()],
	])("Given a thread named by %s, Then the same thread is read", async (_name, key) => {
		const done = await inShared("Named chat");
		await steps(done, [{ seq: 1, text: "Found it." }]);
		expect(bodyOf((await read(key(done))).text)).toBe("Found it.");
	});

	it("Given a schedule run's link, Then the run is read, not the schedule its link starts with", async () => {
		const done = await inShared("Nightly check");
		await steps(done, [{ seq: 1, text: "All is well." }]);
		expect(
			bodyOf((await read(`/schedules/${randomUUID()}/runs/${done}`)).text),
		).toBe("All is well.");
	});

	it("Given 8 characters that fit two threads, Then it answers with both links and reads neither", async () => {
		const head = "abcdef01";
		const [a, b] = [randomUUID(), randomUUID()].map((id) => head + id.slice(8));
		await inShared("One", { id: a });
		await inShared("Two", { id: b });
		const out = await read(head);
		expect(out.isError).toBe(true);
		expect(out.value.error).toBe("ambiguous");
		expect(out.value.message).toContain(`"One" (/threads/${a})`);
		expect(out.value.message).toContain(`"Two" (/threads/${b})`);
	});

	it.each([
		["a fenced report after prose", 'The pool ran dry.\n\n```json\n{"summary":"pool saturated","rootCause":"retries"}\n```', "The pool ran dry."],
		["a cut-off report after prose", 'The pool ran dry.\n\n```json\n{"summary":"pool satu', "The pool ran dry."],
		["only a bare report", '{"summary":"pool saturated","rootCause":"retries"}', NO_ANSWER],
		["a fenced report between prose", 'Before.\n\n```json\n{"summary":"pool saturated","rootCause":"retries"}\n```\n\nAfter.', "Before."],
		["a cut-off report with its fields reordered", 'Answer.\n```json\n{"rootCause":null,"summary":"pool satu', "Answer."],
		["a report with its fields reordered", 'The pool ran dry.\n{"rootCause":null,"summary":"pool saturated"}', "The pool ran dry."],
	])("Given a saved report thread whose last reply is %s, Then the answer keeps only the prose, never the report", async (_name, text, prose) => {
		const done = await inShared("Saved report", { kind: "report" });
		await steps(done, [{ seq: 1, text }]);
		expect(bodyOf((await read(done)).text)).toBe(prose);
	});

	it("Given a final step that only called a tool, Then it says there is no answer, not an earlier step's text", async () => {
		const done = await inShared("Tool-only finish");
		await steps(done, [
			{ seq: 1, text: "Checking the logs now." },
			{ seq: 2, text: "", toolCalls: TOOL },
		]);
		expect(bodyOf((await read(done)).text)).toBe(NO_ANSWER);
	});

	it("A sub-agent's tool argument named path cannot hide the thread's own reply", async () => {
		const done = await inShared("Nested tool");
		await steps(done, [
			{ seq: 1, text: "Parent answer" },
			{ seq: 2, text: "", path: ["child"], toolCalls: [{ toolCallId: "c", name: "Read", args: { path: [] } }] },
		]);
		expect(bodyOf((await read(done)).text)).toBe("Parent answer");
	});

	it("Given lost events, Then it gives the count and withholds an answer it can't be sure of", async () => {
		const done = await inShared("Incomplete record", { eventsLost: 2 });
		await steps(done, [{ seq: 1, text: "Earlier turn" }]);
		expect(bodyOf((await read(done)).text)).toBe(
			"Part of its record was lost (2 events), so its last answer can't be told.",
		);
	});

	it("Given a folded final step and a later step on another branch, Then the answer is the last one shown on the thread's own branch", async () => {
		const done = await inShared("Rewound chat");
		await steps(done, [
			{ seq: 1, text: "First answer, kept." },
			{ seq: 2, text: "Second answer, rewound away.", foldedBy: randomUUID() },
			{ seq: 9, text: "Another branch's step.", branchId: "engine-branch-2" },
		]);
		expect(bodyOf((await read(done)).text)).toBe("First answer, kept.");
	});

	it("Given an answer one character over `maxChars`, Then it is cut there and says how long it is; at the limit it is whole", async () => {
		const over = await inShared("Long answer");
		await steps(over, [{ seq: 1, text: `${"a".repeat(500)}B` }]);
		expect(bodyOf((await read(over, { maxChars: 500 })).text)).toBe(
			`${"a".repeat(500)}\n…[cut at 500 of 501 characters; raise \`maxChars\` for more]`,
		);
		const exact = await inShared("Exact answer");
		await steps(exact, [{ seq: 1, text: "b".repeat(500) }]);
		expect(bodyOf((await read(exact, { maxChars: 500 })).text)).toBe("b".repeat(500));
	});

	it("Given a running thread, Then it says there is no answer yet and gives none of its words", async () => {
		const live = await inShared("Running chat", { status: "running" });
		await steps(live, [{ seq: 1, text: "Half a thought." }]);
		const out = await read(live);
		expect(out.text).toContain(`${short(live)} "Running chat" · working since `);
		expect(bodyOf(out.text)).toBe(
			"No answer yet. `messages` and `activity` show what it did so far.",
		);
	});

	it("Given a failed thread, Then its last words come marked as no answer", async () => {
		const failed = await inShared("Failed chat", { status: "failed", error: "The agent crashed." });
		await steps(failed, [{ seq: 1, text: "Trying the pool." }]);
		const out = await read(failed);
		expect(out.text.split("\n")[0]).toContain("): The agent crashed. · ");
		expect(bodyOf(out.text)).toBe(
			"It did not finish. Its last words, not an answer:\nTrying the pool.",
		);
	});

	it.each([
		["restart", "PrismaLens restarted"],
		["agent_exit", "its agent exited"],
		["sign_in", "its agent has to sign in"],
		["sleep", "this computer slept"],
	])("Given a turn cut by %s, Then result and messages both say so, and that its last message may have been acted on", async (cutCause, by) => {
		const cut = await inShared("Cut chat", { cutTurnId: "t1", cutCause });
		await steps(cut, [{ seq: 1, text: "Deleting the old rows." }]);
		const may = "its turn was cut, and what it was last told may already have been acted on";
		const result = await read(cut);
		expect(result.text.split("\n")[0]).toContain(`interrupted since `);
		expect(result.text.split("\n")[0]).toContain(`: ${by}: ${may} · `);
		expect(bodyOf(result.text)).toBe(
			`This turn did not finish: ${may}. Look at \`changes\` before you ask for the same thing again.\nIt did not finish. Its last words, not an answer:\nDeleting the old rows.`,
		);
		expect((await read(cut, { view: "messages" })).text).toContain(
			`\nIts last turn was cut: ${may}.\n`,
		);
	});

	it("Given a thread with no messages, no title and no start time, Then it is read as what it is", async () => {
		const bare = await thread(null, { repositoryId: shared, harness: null, model: null });
		const out = await read(bare);
		expect(out.isError).toBe(false);
		expect(out.text.startsWith(`${short(bare)} "Untitled" · done since `)).toBe(true);
		expect(bodyOf(out.text)).toBe(NO_ANSWER);
		const messages = await read(bare, { view: "messages" });
		expect(bodyOf(messages.text)).toBe(
			'Nothing here.\n\nOnly what is new next time: pass `after` "0.0".',
		);
	});
});

describe("pl_thread_read: who may read", () => {
	it.each(["result", "pending", "messages", "activity", "changes"])(
		"Given another project's thread that is not linked, Then `%s` answers not_found and gives none of its words",
		async (view) => {
			const theirs = await thread("Someone else's chat", { repositoryId: await project("theirs") });
			await steps(theirs, [{ seq: 1, text: "A private answer." }]);
			const out = await read(theirs, { view });
			expect(out.isError).toBe(true);
			expect(out.value).toMatchObject({
				error: "not_found",
				message: `No thread "${theirs}" that you can read.`,
			});
			expect(out.text).not.toContain("private");
			expect(out.text).not.toContain("Someone");
		},
	);

	it("Given another project's thread that messaged this one, Then it can be read", async () => {
		const linked = await thread("Linked chat", { repositoryId: await project("linked") });
		await steps(linked, [{ seq: 1, text: "A shared answer." }]);
		await (await pl.prisma()).threadMessage.create({
			data: { rootId: linked, fromId: linked, toId: reader, type: "message", text: "hi", requestId: randomUUID() },
		});
		expect(bodyOf((await read(linked)).text)).toBe("A shared answer.");
	});

	it("Given its own link, or `starter` with no starter, Then each is refused by name", async () => {
		const self = await read(reader);
		expect(self.value).toMatchObject({ error: "invalid_input", message: "That is this thread itself." });
		const starter = await read("starter");
		expect(starter.value).toMatchObject({ error: "invalid_input", message: "No thread started this one." });
	});

	it("Given a thread another started with no project on either, Then `starter` is read by it", async () => {
		const parent = await thread("Parent chat");
		await steps(parent, [{ seq: 1, text: "Check the queue." }]);
		const child = await thread("Child chat", { parentId: parent, status: "running" });
		const out = await call(child, "pl_thread_read", { thread: "starter" });
		expect(bodyOf(out.text)).toBe("Check the queue.");
	});
});

describe("pl_thread_read: messages, activity and pending", () => {
	const say = (seq: number, text: string, origin = { kind: "person" }) => ({
		seq,
		event: { kind: "operator_message", text, mode: "queue", delivered: true, origin },
	});

	it("Given a long conversation, Then the newest part comes first and `before` and `after` page through every message once", async () => {
		const done = await inShared("Paged chat");
		await steps(done, Array.from({ length: 6 }, (_, i) => ({ seq: i + 1, text: `${i + 1}`.repeat(200) })));
		const newest = await read(done, { view: "messages", maxChars: 500 });
		const said = (text: string) => [...text.matchAll(/^\[agent [^\]]+\] (\d)/gm)].map((m) => m[1]);
		expect(said(newest.text)).toEqual(["5", "6"]);
		const older = await read(done, { view: "messages", maxChars: 500, before: cursorIn(newest.text, "before") });
		expect(said(older.text)).toEqual(["3", "4"]);
		const oldest = await read(done, { view: "messages", maxChars: 500, before: cursorIn(older.text, "before") });
		expect(said(oldest.text)).toEqual(["1", "2"]);
		expect(cursorIn(oldest.text, "before")).toBeUndefined();

		const after = cursorIn(newest.text, "after");
		expect(bodyOf((await read(done, { view: "messages", after })).text)).toBe(
			`Nothing new.\n\nOnly what is new next time: pass \`after\` "${after}".`,
		);
		await steps(done, [{ seq: 7, text: "7 is new" }]);
		expect(said((await read(done, { view: "messages", after })).text)).toEqual(["7"]);
	});

	it("Given a cursor from before a rerun, Then it says the record started over and gives the newest", async () => {
		const done = await inShared("Rerun chat");
		await steps(done, [{ seq: 1, text: "Second run." }]);
		await set(done, { eventGeneration: 1 });
		const out = await read(done, { view: "messages", after: "0.5" });
		expect(out.text).toContain("Its record was started over since that cursor, so this is the newest.");
		expect(out.text).toContain("] Second run.");
	});

	it.each([
		["both ways at once", { after: "0.1", before: "0.2" }, "Pass `after` or `before`, not both."],
		["a cursor it did not give", { after: "latest" }, "`after` is not a cursor pl_thread_read gave."],
	])("Given %s, Then it is refused", async (_name, args, message) => {
		const done = await inShared("Cursor chat");
		const out = await read(done, { view: "messages", ...args });
		expect(out.value).toMatchObject({ error: "invalid_input", message });
	});

	it("Given messages from a person, a thread and PrismaLens, Then each line names who said it", async () => {
		const done = await inShared("Spoken chat");
		await events(done, [
			say(1, "Look at the pool."),
			say(2, "Use the replica.", { kind: "thread", id: reader, name: "Reader", link: `/threads/${reader}` } as never),
			say(3, "Resuming.", { kind: "system" }),
		]);
		await steps(done, [{ seq: 4, text: "Looking." }, { seq: 5, text: "Inside.", path: ["sub"] }]);
		const out = await read(done, { view: "messages" });
		expect(bodyOf(out.text).split("\n").slice(0, 4)).toEqual([
			"[user 2026-12-01T10:00Z] Look at the pool.",
			'[thread "Reader" 2026-12-01T10:00Z] Use the replica.',
			"[PrismaLens 2026-12-01T10:00Z] Resuming.",
			"[agent 2026-12-01T10:00Z] Looking.",
		]);
		expect(out.text).not.toContain("Inside.");
	});

	it("Given tool calls, Then activity names each with its input, a failed one with its error, and marks a sub-agent's", async () => {
		const done = await inShared("Busy chat");
		await steps(done, [
			{ seq: 1, text: "Listing.", toolCalls: TOOL },
			{ seq: 2, text: "", path: ["sub"], toolCalls: [{ toolCallId: "t2", name: "Read", args: { file: "a.ts" } }] },
		]);
		await events(done, [
			{ seq: 3, event: { kind: "tool_result", result: { toolCallId: "t1", name: "Bash", ok: false, error: "no such folder" } } },
			{ seq: 4, event: { kind: "tool_result", path: ["sub"], result: { toolCallId: "t2", name: "Read", ok: true } } },
		]);
		const at = "2026-12-01T10:00Z";
		expect(bodyOf((await read(done, { view: "activity" })).text).split("\n").slice(0, 4)).toEqual([
			`${at} said: Listing.`,
			`${at} ran Bash {"command":"ls"}`,
			`${at} sub-agent ran Read {"file":"a.ts"}`,
			`${at} Bash failed: no such folder`,
		]);
	});

	it("Given a call recorded again as its input arrived, Then activity names it once with all of its input, read back or from a cursor", async () => {
		const done = await inShared("Streaming chat");
		const call = (seq: number, name: string, args: Record<string, unknown>) => ({ seq, text: "", toolCalls: [{ toolCallId: "t1", name, args }] });
		await steps(done, [
			{ seq: 1, text: "Listing." },
			call(2, "Terminal", {}),
			call(3, "ls", { command: "ls" }),
			call(4, "ls", { command: "ls", timeout: 5 }),
		]);
		const at = "2026-12-01T10:00Z";
		const ran = `${at} ran ls {"command":"ls","timeout":5}`;
		const back = bodyOf((await read(done, { view: "activity" })).text).split("\n");
		expect(back.slice(0, 3)).toEqual([`${at} said: Listing.`, ran, ""]);
		const on = bodyOf((await read(done, { view: "activity", after: "0.1" })).text).split("\n");
		expect(on.slice(0, 2)).toEqual([ran, ""]);
	});

	it("Given an open question and messages not taken yet, Then pending gives both and the link the user answers at", async () => {
		const asking = await inShared("Asking chat");
		const db = await pl.prisma();
		const openedAt = new Date("2026-12-01T10:00:00Z");
		const askId = randomUUID();
		await db.toolAsk.create({
			data: {
				askId,
				threadId: asking,
				status: "open",
				openedAt,
				ask: JSON.stringify({
					askId,
					threadId: asking,
					kind: "question",
					title: "Which pool?",
					openedAt: openedAt.toISOString(),
					source: { kind: "tool", tool: "pl_ask_user", requestId: "q-1" },
					requiresHost: false,
					questions: [{ id: "q", prompt: "Which pool?", multiSelect: false, allowOther: false, options: [{ id: "a", label: "Primary" }, { id: "b", label: "Replica" }] }],
				}),
			},
		});
		const [taken, queued] = [randomUUID(), randomUUID()];
		await events(asking, [
			{ seq: 1, event: { kind: "message_queued", messageId: taken, text: "a" } },
			{ seq: 2, event: { kind: "message_queued", messageId: queued, text: "b" } },
			{ seq: 3, event: { kind: "operator_message", messageId: taken, text: "a", mode: "queue", delivered: true } },
		]);
		await db.threadMessage.create({
			data: { rootId: reader, fromId: reader, toId: asking, type: "message", text: "c", state: "held", requestId: randomUUID() },
		});
		const out = await read(asking, { view: "pending" });
		expect(out.text.split("\n")[0]).toContain("question since 2026-12-01T10:00Z ");
		expect(out.text.split("\n").slice(1)).toEqual([
			`Waits for the user, who answers in PrismaLens (/threads/${asking}):`,
			"- question since 2026-12-01T10:00Z: Which pool?",
			"2 messages its agent hasn't taken yet.",
		]);
	});

	it("Given nothing pending, Then pending says so for both", async () => {
		const done = await inShared("Quiet chat");
		expect((await read(done, { view: "pending" })).text.split("\n").slice(1)).toEqual([
			"Nothing waits for the user.",
			"No messages wait for its agent.",
		]);
	});
});

describe("pl_thread_read: changes", () => {
	it("Given a thread with no folder yet and one in a plain folder, Then each says why there is nothing to show", async () => {
		const none = await inShared("No folder");
		expect(bodyOf((await read(none, { view: "changes" })).text)).toBe("It has no folder yet.");
		const plain = await inShared("Plain folder", {
			workspace: JSON.stringify({ layout: "folder", cwd: pl.workspace, repos: [] }),
		});
		expect(bodyOf((await read(plain, { view: "changes" })).text)).toBe(
			"It works in a plain folder with no git, so its changes aren't tracked.",
		);
	});

	it("Given a linked pull request, Then its state, checks and review are given as last stored", async () => {
		const done = await inShared("PR chat");
		await (await pl.prisma()).pullRequest.create({
			data: {
				investigationId: done,
				host: "github",
				repo: "acme/cart",
				number: 7,
				url: "https://github.com/acme/cart/pull/7",
				title: "Fix totals",
				state: "open",
				review: "approved",
				source: "branch",
			},
		});
		expect(bodyOf((await read(done, { view: "changes" })).text)).toContain(
			"PR #7 open, checks none, review approved: Fix totals https://github.com/acme/cart/pull/7",
		);
	});
});

describe("pl_thread_list", () => {
	it("Given a project's threads, Then every other one is listed, newest activity first, with a set", async () => {
		const own = await project("list-all");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		const old = await thread("Old", { repositoryId: own, lastActivityAt: new Date(Date.now() - 60_000) });
		const fresh = await thread("Fresh", { repositoryId: own });
		await thread("Elsewhere", { repositoryId: shared });
		const out = await call(caller, "pl_thread_list");
		expect(out.isError).toBe(false);
		expect(out.text.split("\n")[0]).toMatch(/^2 threads; set `s[0-9a-f]{10}` names them all for an hour\.$/);
		expect(listed(out.text)).toEqual([short(fresh), short(old)]);
	});

	it("Given a query, Then titles match before messages, a message match shows its words, and other projects stay out", async () => {
		const own = await project("list-query");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		const said = await thread("Slow orders", { repositoryId: own });
		await steps(said, [{ seq: 1, text: "It is the checkout pool again." }]);
		const titled = await thread("Fix the Checkout Pool leak", { repositoryId: own, lastActivityAt: new Date(0) });
		await thread("Review the docs", { repositoryId: own });
		await thread("Checkout pool elsewhere", { repositoryId: shared });
		const out = await call(caller, "pl_thread_list", { query: "checkout pool" });
		expect(listed(out.text)).toEqual([short(titled), short(said)]);
		expect(out.text.split("\n").find((l) => l.includes(short(said)))).toMatch(/ · says ".*checkout pool again.*"$/);
	});

	it.each([
		["_", "Fix a_b leak", "Fix axb leak"],
		["%", "Cut 100% of retries", "Cut 100 of retries"],
	])("Given a query with %s, Then it matches the character itself, not as a wildcard", async (char, literal, lookalike) => {
		const own = await project("list-literal");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		const hit = await thread(literal, { repositoryId: own });
		await thread(lookalike, { repositoryId: own });
		expect(listed((await call(caller, "pl_thread_list", { query: char })).text)).toEqual([short(hit)]);
	});

	it("Given a query that matches nothing, Then it says so and gives no set", async () => {
		const out = await call(reader, "pl_thread_list", { query: "zzz-no-such-words" });
		expect(out.isError).toBe(false);
		expect(out.text.split("\n")[0]).toBe("No threads match.");
		expect(out.text).not.toContain("set `");
	});

	it("Given a thread with no project and nothing it may see, Then the empty list says why", async () => {
		const alone = await thread("No project", { status: "running" });
		const out = await call(alone, "pl_thread_list", {});
		expect(out.text.split("\n")).toEqual([
			"No threads match.",
			"This thread has no project, so it finds only threads it started or exchanged messages with.",
		]);
		expect((await call(reader, "pl_thread_list", { query: "zzz-no-such-words" })).text).not.toContain("no project");
	});

	it("Given more threads than one listing looks at, Then it says only the newest were looked at", async () => {
		const own = await project("list-many");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		await (await pl.prisma()).investigation.createMany({
			data: Array.from({ length: 1_001 }, (_, i) => ({ repositoryId: own, title: `Build ${i}`, kind: "chat", status: "completed" })),
		});
		const out = await call(caller, "pl_thread_list", { limit: 1 });
		expect(out.text.split("\n")[0]).toMatch(/^1000 threads; /);
		expect(out.text).toContain("Only the 1000 threads with the newest activity were looked at.");
	});

	it("Given more matches than `limit`, Then the cursor gives the rest in the same order, and another thread cannot use it", async () => {
		const own = await project("list-pages");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		const ids: string[] = [];
		for (let i = 0; i < 3; i++)
			ids.push(await thread(`Page ${i}`, { repositoryId: own, lastActivityAt: new Date(Date.now() - i * 60_000) }));
		const first = await call(caller, "pl_thread_list", { limit: 2 });
		expect(listed(first.text)).toEqual(ids.slice(0, 2).map(short));
		const cursor = cursorIn(first.text, "cursor") as string;
		expect(first.text).toContain(`1 more: pass \`cursor\` "${cursor}".`);
		expect(listed((await call(caller, "pl_thread_list", { cursor, limit: 2 })).text)).toEqual(ids.slice(2).map(short));
		const other = await call(reader, "pl_thread_list", { cursor });
		expect(other.value).toMatchObject({ error: "not_found", message: "That cursor is no longer kept." });
	});

	it("Given threads by status, starter, settled, archived and idle, Then each filter keeps only its own", async () => {
		const own = await project("list-filters");
		const caller = await thread("Caller", { repositoryId: own, status: "running" });
		const at = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000);
		const mine = await thread("Mine", { repositoryId: own, parentId: caller, status: "running" });
		const failed = await thread("Failed", { repositoryId: own, status: "failed", lastActivityAt: at(0.01) });
		const settled = await thread("Settled", { repositoryId: own, lastActivityAt: at(0.02), settledAt: new Date() });
		const archived = await thread("Archived", { repositoryId: own, lastActivityAt: at(0.03), archivedAt: new Date() });
		const idle = await thread("Idle", { repositoryId: own, lastActivityAt: at(2) });
		const ask = async (args: Record<string, unknown>) => listed((await call(caller, "pl_thread_list", args)).text);
		expect(await ask({})).toEqual([mine, failed, idle].map(short));
		expect(await ask({ startedBy: "me" })).toEqual([short(mine)]);
		expect(await ask({ startedBy: "user" })).toEqual([failed, idle].map(short));
		expect(await ask({ status: ["failed"] })).toEqual([short(failed)]);
		expect(await ask({ settled: true })).toEqual([mine, failed, settled, idle].map(short));
		expect(await ask({ archived: true })).toEqual([mine, failed, archived, idle].map(short));
		expect(await ask({ idleDays: 1 })).toEqual([short(idle)]);
		const all = (await call(caller, "pl_thread_list")).text;
		expect(all).toContain("1 settled left out; `settled: true` shows them.");
	});
});

describe("pl_catalog", () => {
	it("Given a project thread, Then it names every project with its id, the agents, the levels up to its own, and the room left", async () => {
		const own = await project("catalog");
		const other = await project("catalog-other");
		await (await pl.prisma()).setting.create({
			data: { key: "threads.tree", value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10, pairPerDay: 20 }) },
		});
		const caller = await thread("Caller", { repositoryId: own, status: "running", accessLevel: "auto-edits" });
		await thread("Started", { repositoryId: own, parentId: caller, status: "running" });
		const out = await call(caller, "pl_catalog");
		const lines = out.text.split("\n");
		expect(lines.slice(0, 1)).toEqual(["Projects:"]);
		const rows = await (await pl.prisma()).repository.findMany();
		expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([own, other]));
		expect(lines.filter((l) => l.includes(": id ")).sort()).toEqual(rows.map((r) => `- ${r.fullName}: id ${r.id}${r.plain ? "; a plain folder with no git" : ""}`).sort());
		expect(lines).toContain("Permission levels you may give a thread: supervised, auto-edits.");
		expect(out.text).toMatch(/\nThreads running: \d+ of \d+, so \d+ more may start now\./);
		expect(lines.find((l) => l.startsWith("- claude-code ("))).toContain("; models ");
	});

	it("Given a thread with no project, Then it still names the projects, and an agent that is not installed is said plainly", async () => {
		const bare = await thread("Bare", { status: "running" });
		expect((await call(bare, "pl_catalog")).text).toContain(`: id ${shared}\n`);
		const out = await call(bare, "pl_catalog", { agent: "nobody" });
		expect(out.value).toMatchObject({ error: "not_found", message: 'No agent "nobody" is installed here.' });
	});

	it("Given one agent by name, Then it is given in full with its recent use, and no projects", async () => {
		const out = await call(reader, "pl_catalog", { agent: "claude-code" });
		expect(out.text.startsWith("- claude-code (")).toBe(true);
		expect(out.text).toContain("Used in the last 7 days: ");
		expect(out.text).not.toContain("Projects:");
	});
});

/** Written by hand, not read from the registry: a tool that went missing would vanish from both sides. */
const ANYWHERE = [
	"pl_catalog",
	"pl_thread_list",
	"pl_thread_read",
	"pl_thread_stop",
	"pl_thread_wait",
];

describe("The thread tools are there in every kind of thread", () => {
	const kinds: [string, () => Promise<Parameters<typeof thread>[1]>][] = [
		["no project", async () => ({})],
		["a project, in a copy of it", async () => ({ repositoryId: shared, workspace: JSON.stringify({ layout: "single", cwd: join(pl.workspace, "copy"), repos: [] }) })],
		["a project, in the user's checkout", async () => ({ repositoryId: shared, workspace: JSON.stringify({ layout: "in_place", cwd: join(pl.workspace, "checkout"), repos: [] }) })],
		["a plain folder with no git", async () => {
			const dir = join(pl.workspace, `plain-${randomUUID().slice(0, 6)}`);
			mkdirSync(dir);
			writeFileSync(join(dir, "notes.txt"), "hi\n");
			return { repositoryId: (await (await pl.prisma()).repository.create({ data: { sourceKind: "folder", fullName: "notes", url: dir, plain: true } })).id };
		}],
	];

	it.each(
		kinds.flatMap(([kind, data]) =>
			[
				[kind, "claude-code", data] as const,
				[kind, "opencode", data] as const,
			],
		),
	)("Given a thread with %s run by %s, Then each tool is listed or found by search, and answers", async (_kind, agent, data) => {
		const id = await thread("Any thread", { status: "running", harness: agent, ...(await data()) });
		const g = await pl.gateway();
		for (const attended of [true, false]) {
			const lease = await g.lease(id, "prismalens-any", agent, undefined, { attended, agent });
			const send = async (method: string, params: object) => {
				const res = await fetch(lease?.url as string, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
						"mcp-protocol-version": "2025-06-18",
						authorization: `Bearer ${lease?.token}`,
					},
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
				});
				const text = await res.text();
				return JSON.parse(text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) as string)).result;
			};
			const direct = ((await send("tools/list", {})) as { tools: { name: string }[] }).tools.map((t) => t.name);
			const search = direct.includes("pl_tools_search");
			expect(search).toBe(agent === "opencode");
			const answers: Record<string, string> = {};
			for (const name of ANYWHERE) {
				const args =
					name === "pl_thread_stop"
						? { threads: ["starter"], requestId: "any-thread-stop" }
						: name === "pl_thread_read"
							? { thread: "starter" }
							: {};
				const found =
					direct.includes(name) ||
					(search && JSON.stringify(await send("tools/call", { name: "pl_tools_search", arguments: { query: name } })).includes(name));
				const out = direct.includes(name)
					? await send("tools/call", { name, arguments: args })
					: await send("tools/call", { name: "pl_tools_call", arguments: { name, arguments: args } });
				answers[name] = `${found ? "found" : "missing"}: ${out.isError ? (JSON.parse(out.content[0].text.split("\n").slice(1).join("\n")).message as string) : "ok"}`;
			}
			expect(answers).toEqual({
				pl_catalog: "found: ok",
				pl_thread_list: "found: ok",
				pl_thread_read: "found: No thread started this one.",
				pl_thread_stop: "found: No thread started this one.",
				pl_thread_wait: "found: You started no thread that is still open.",
			});
		}
	});
});

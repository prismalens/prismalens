// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a connected app starts and messages threads: what reaches the door that admits it, and what
 * the app is told for each of the door's answers. The door itself is faked; real SQLite behind it.
 */
import type { ToolOutcome } from "@prismalens/integrations/harness";
import { executeTool } from "@prismalens/integrations/harness";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NotAdmitted, ThreadCaller } from "../../src/modules/thread-tools/caller.js";
import type { ThreadTools } from "../../src/modules/thread-tools/thread-tools.service.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 20_000 }); // about 3x the slowest case (#1154)

const pl = new ScenarioApp();
const { project, thread, steps, events, call } = threadKit(pl);
const LINK = (id: string) => `http://localhost:3000/threads/${id}`;
const KEY = "request-1";

let shared: string;
let tools: ThreadTools;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
	const { ThreadTools } = await import("../../src/modules/thread-tools/thread-tools.service.js");
	tools = pl.resolve<ThreadTools>(ThreadTools) as ThreadTools;
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

/** An app whose door gives these answers; asking it `check` or `once` is a mistake here. */
function app(over: Partial<ThreadCaller> = {}): ThreadCaller {
	return {
		audience: "outside",
		id: "app:one",
		visible: async () => ({ repositoryId: shared }),
		mine: async () => ({ triggerReason: "app:one" }),
		projects: async () => ({ id: shared }),
		check: vi.fn(async () => null),
		level: async () => "supervised",
		room: async () => ({ running: 0, limit: 4 }),
		link: (path) => `http://localhost:3000${path}`,
		stopper: async () => ({ kind: "thread", id: "one", name: "One" }),
		noteRead: async () => {},
		once: vi.fn((_call, act) => act(async () => {}, null) as Promise<ToolOutcome>),
		...over,
	};
}
async function outside(as: ThreadCaller, name: string, args: Record<string, unknown>) {
	const tool = tools.outside(as).find((t) => t.name === name);
	const got = await executeTool(tool as never, args, { runId: "", signal: new AbortController().signal });
	const text = got.output.split("\n").slice(1).join("\n");
	return { text, failure: got.isError ? JSON.parse(text) : null };
}

const START = { text: "Fix the retry loop.", title: "Fix the retry loop", requestId: KEY };

describe("A connected app starts a thread", () => {
	it("Given every field, Then the door gets each as written, once and with the request id, and nothing is checked before it", async () => {
		const id = await thread("Fix the retry loop", { repositoryId: shared, status: "pending" });
		const start = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		const as = app({ start });
		const text = "  /clear\nFix the retry loop.\n";
		const out = await outside(as, "pl_thread_start", {
			...START,
			text,
			project: shared,
			workIn: "checkout",
			agent: "codex",
			model: "gpt-x",
			effort: "high",
			permission: "auto-edits",
		});
		expect(start.mock.calls).toEqual([
			[
				{ projectId: shared, text, title: "Fix the retry loop", workIn: "checkout", agent: "codex", model: "gpt-x", effort: "high", level: "auto-edits" },
				KEY,
			],
		]);
		expect(as.check).not.toHaveBeenCalled();
		expect(as.once).not.toHaveBeenCalled();
		const lines = out.text.split("\n");
		expect(lines[0]).toBe("Started. Hear how it goes with pl_thread_wait.");
		expect(lines[1]).toMatch(new RegExp(`^- ${short(id)} "Fix the retry loop" · working since .*: not started yet · project .* · ${LINK(id)}$`));
		expect(lines).toHaveLength(2);
	});

	it("Given only the task, Then no project is named and what was left out is not guessed", async () => {
		const id = await thread("Fix the retry loop", { repositoryId: shared, status: "pending" });
		const start = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		await outside(app({ start }), "pl_thread_start", START);
		expect(start.mock.calls).toEqual([[{ projectId: null, text: START.text, title: START.title }, KEY]]);
	});

	it("Given a request the door had admitted before, Then the answer says nothing new was started and how that thread stands now", async () => {
		const id = await thread("Fix the retry loop", { repositoryId: shared });
		const out = await outside(
			app({ start: async () => ({ state: "started", threadId: id, replayed: true }) }),
			"pl_thread_start",
			START,
		);
		expect(out.text.split("\n")[0]).toBe("This request had already started a thread, so nothing new was started. It stands so now:");
		expect(out.text.split("\n")[1]).toContain(`${short(id)} "Fix the retry loop" · done since `);
	});

	it("Given a repeat about a thread it can't read any more, Then its id is still given, and nothing of the thread", async () => {
		const id = await thread("Private words", { repositoryId: await project("theirs") });
		const out = await outside(
			app({ start: async () => ({ state: "started", threadId: id, replayed: true }) }),
			"pl_thread_start",
			START,
		);
		expect(out.text.split("\n")[1]).toBe(`- thread ${id}, which you can't read any more`);
	});

	it.each<[string, NotAdmitted, string, string]>([
		["the user ended its access", { code: "off" }, "off", "Not started. The user ended your access."],
		["it may only look", { code: "view_only" }, "view_only", "Not started. The user lets you look, not start or message threads."],
		["the level is above its own", { code: "above_level" }, "above_level", "Not started. That needs a higher permission level than the user gave you."],
		["it has all it may run", { code: "limit_reached" }, "limit_reached", "Not started. As many threads as you may run at once are running."],
		["the project is not its to use", { code: "not_found" }, "not_found", "Not started. No project with that id that you may use."],
		["the id came with other words", { code: "request_id_conflict" }, "request_id_conflict", "Not started. That `requestId` was used before with other arguments."],
		["the user's own start would fail", { code: "refused", message: "Codex is not signed in." }, "refused", "Not started. Codex is not signed in."],
	])("Given %s, Then the answer leads with not started, and says why", async (_name, answer, error, message) => {
		const out = await outside(app({ start: async () => answer }), "pl_thread_start", START);
		expect(out.failure).toMatchObject({ error, message });
	});

	it.each([
		["an agent there is none of", { agent: "nobody" }, "not_found", 'Not started. There is no agent "nobody".'],
		["a title of eight words", { title: "one two three four five six seven eight" }, "invalid_input", "Not started. Its title can't be used: Use 1 to 7 words."],
	])("Given %s, Then the door is not asked", async (_name, args, error, message) => {
		const start = vi.fn();
		const out = await outside(app({ start }), "pl_thread_start", { ...START, ...args });
		expect(out.failure).toMatchObject({ error, message });
		expect(start).not.toHaveBeenCalled();
	});

	it("Given the user's own title of two words, Then the thread is started with it", async () => {
		const id = await thread("slow count");
		const start = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		const out = await outside(app({ start }), "pl_thread_start", { ...START, title: "slow count" });
		expect(out.failure).toBeNull();
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ title: "slow count" }), START.requestId);
	});

	it.each([
		["no request id", { requestId: undefined }, "requestId"],
		["an empty task", { text: " \n " }, "text"],
	])("Given %s, Then the call is refused naming the field", async (_name, args, field) => {
		const start = vi.fn();
		const out = await outside(app({ start }), "pl_thread_start", { ...START, ...args });
		expect(out.failure.error).toBe("invalid_input");
		expect(out.failure.message).toContain(` ${field}: `);
		expect(start).not.toHaveBeenCalled();
	});
});

describe.each([
	["pl_thread_start", "start", START],
	["pl_thread_send", "send", { thread: "0badcafe", requestId: KEY }],
] as const)("The length of the words given to %s", (name, door, args) => {
	it("Given more than 4,000 characters, Then the refusal gives the limit and the length sent, and the door is not asked", async () => {
		const asked = vi.fn();
		const out = await outside(app({ [door]: asked }), name, { ...args, text: "a".repeat(4_321) });
		expect(out.failure).toMatchObject({
			error: "invalid_input",
			message: expect.stringContaining("text: 4321 characters were sent and at most 4000 fit, so shorten it by 321."),
		});
		expect(asked).not.toHaveBeenCalled();
	});

	it("Given exactly 4,000 characters, Then all of them reach the door", async () => {
		const id = await thread("Long words", { repositoryId: shared });
		const asked = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		const text = "a".repeat(4_000);
		await outside(app({ [door]: asked }), name, { ...args, ...(door === "send" ? { thread: id } : {}), text });
		expect(asked.mock.calls).toEqual([[expect.objectContaining({ text }), KEY]]);
	});
});

describe("A connected app messages a thread", () => {
	const send = (as: ThreadCaller, args: Record<string, unknown>) =>
		outside(as, "pl_thread_send", { text: "Now add a test.", requestId: KEY, ...args });

	it.each([
		["its link", LINK],
		["its id", (id: string) => id],
		["the first 8 characters of its id", short],
	])("Given a thread by %s, Then the door gets its whole id and the words as written", async (_name, name) => {
		const id = await thread("Retry loop", { repositoryId: shared });
		const door = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		const out = await send(app({ send: door }), { thread: name(id), text: " /compact now " });
		expect(door.mock.calls).toEqual([[{ threadId: id, text: " /compact now " }, KEY]]);
		expect(out.text.split("\n")[0]).toBe("Sent, and its turn has started. Hear how it goes with pl_thread_wait.");
		expect(out.text.split("\n")[1]).toContain(`${short(id)} "Retry loop" · `);
	});

	it("Given `reopen`, Then the door is told, and only then", async () => {
		const id = await thread("Retry loop", { repositoryId: shared });
		const door = vi.fn(async () => ({ state: "started" as const, threadId: id, replayed: false }));
		await send(app({ send: door }), { thread: id, reopen: true });
		expect(door.mock.calls).toEqual([[{ threadId: id, text: "Now add a test.", reopen: true }, KEY]]);
	});

	it("Given a repeat, Then the answer says it was not sent again, also when the app can't read the thread any more", async () => {
		const own = await thread("Retry loop", { repositoryId: shared });
		const theirs = await thread("Private words", { repositoryId: await project("send-theirs") });
		const door = (threadId: string) => app({ send: async () => ({ state: "started", threadId, replayed: true }) });
		const first = "This request had already been sent, so it was not sent again. The thread stands so now:";
		const read = (await send(door(own), { thread: own })).text.split("\n");
		expect(read[0]).toBe(first);
		expect(read[1]).toContain(`${short(own)} "Retry loop" · done since `);
		expect((await send(door(theirs), { thread: theirs })).text).toBe(`${first}\n- thread ${theirs}, which you can't read any more`);
	});

	it.each<[string, NotAdmitted, string, string, string]>([
		["is running", { code: "busy" }, "busy", 'Not sent. "Retry loop" is running, and takes no message until its turn ends.', "pl_thread_wait"],
		["is settled", { code: "settled" }, "settled", 'Not sent. "Retry loop" is settled: the user is done with it.', "`reopen: true`"],
		["is not the app's to reach", { code: "not_found" }, "not_found", "Not sent. No such thread that you may reach.", "pl_thread_list"],
		["is above the app's level", { code: "above_level" }, "above_level", "Not sent. That needs a higher permission level than the user gave you.", "pl_catalog"],
		["lost its worktree", { code: "refused", message: "Its worktree is gone." }, "refused", "Not sent. Its worktree is gone.", "tell the user"],
	])("Given a thread that %s, Then the answer leads with not sent, says why and what to do", async (_name, answer, error, message, next) => {
		const id = await thread("Retry loop", { repositoryId: shared });
		const out = await send(app({ send: async () => answer }), { thread: id });
		expect(out.failure).toMatchObject({ error, message, next: expect.stringContaining(next) });
	});

	it("Given a short id that fits no thread, Then it says so and the door is not asked", async () => {
		const door = vi.fn();
		const out = await send(app({ send: door }), { thread: "0badcafe" });
		expect(out.failure).toMatchObject({ error: "not_found", message: 'Not sent. No thread "0badcafe" that you can read.' });
		expect(door).not.toHaveBeenCalled();
	});
});

describe("What an app hears of a turn that was cut", () => {
	const CUT = "its turn was cut, and what it was last told may already have been acted on";
	const read = async (id: string) => (await outside(app(), "pl_thread_read", { thread: id })).text;
	const wait = async (id: string) => (await outside(app(), "pl_thread_wait", { threads: [id] })).text;

	it("Given a start that was cut, Then reading and waiting both say so", async () => {
		const id = await thread("Cut start", { repositoryId: shared, status: "failed", cutTurnId: "t1", cutCause: "restart" });
		for (const text of [await read(id), await wait(id)])
			expect(text).toContain(`"Cut start" · interrupted since `);
		expect(await read(id)).toContain(`This turn did not finish: ${CUT}.`);
		expect(await wait(id)).toContain(`: PrismaLens restarted: ${CUT} · `);
	});

	it("Given a send that was cut, whose thread is back to completed, Then both say so and the earlier answer is not given as its words", async () => {
		const id = await thread("Cut send", { repositoryId: shared, status: "completed", cutTurnId: "t2", cutCause: "restart" });
		const input = { kind: "turn_input", inputId: "i1", attempt: 1, chars: 4, partKinds: ["text"] };
		await events(id, [{ seq: 1, event: input }]);
		await steps(id, [{ seq: 2, text: "The first answer." }]);
		await events(id, [{ seq: 3, event: { ...input, inputId: "i2" } }]);
		const text = await read(id);
		expect(text).toContain(`This turn did not finish: ${CUT}.`);
		expect(text).toContain("It did not finish and said nothing.");
		expect(text).not.toContain("The first answer.");
		expect(await wait(id)).toContain(`"Cut send" · interrupted since `);
	});

	it("Given a cut turn in a thread whose automatic updates are paused, Then the pause doesn't hide the cut", async () => {
		const id = await thread("Cut and paused", {
			repositoryId: shared,
			status: "completed",
			cutTurnId: "cut-3",
			cutCause: "restart",
			autoPause: "stopped",
		});
		const text = await wait(id);
		expect(text).toContain(`"Cut and paused" · blocked since `);
		expect(text).toContain(`automatic updates are paused until the user acts; ${CUT} · `);
		expect(await read(id)).toContain(`This turn did not finish: ${CUT}.`);
	});
});

it("A run inside PrismaLens still starts and messages threads with its own fields, not the app's", async () => {
	const me = await thread("Caller", { repositoryId: shared, status: "running" });
	await (await pl.prisma()).setting.create({
		data: { key: "threads.tree", value: JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10, pairPerDay: 20 }) },
	});
	const own = await call(me, "pl_thread_start", { brief: "Fix the retry loop in the checkout.", title: START.title, requestId: "inside-start" });
	expect(own.value).toMatchObject({ status: "started", access: "supervised" });
	const child = await thread("Child", { repositoryId: shared, parentId: me, status: "running" });
	const told = await call(me, "pl_thread_send", { to: child, text: "Hello.", requestId: "inside-send" });
	expect(told.value).toMatchObject({ status: "queued", link: `/threads/${child}` });
	const started = await call(me, "pl_thread_start", { ...START });
	expect(started.value).toMatchObject({ error: "invalid_input", message: expect.stringContaining("brief: ") });
	const sent = await call(me, "pl_thread_send", { thread: me, text: "Hello.", requestId: KEY });
	expect(sent.value).toMatchObject({ error: "invalid_input", message: expect.stringContaining("to: ") });
});

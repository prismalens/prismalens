// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a connected app sees and is refused through the thread tools, and what its activity says of it. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { everything } from "./__fixtures__/admission.js";
import { advance, HTTPS_ORIGIN, prisma } from "./__fixtures__/outside-apps.js";
import {
	api,
	app as running,
	bootOwnerApp,
	clean,
	closeOwnerApp,
	disconnect,
	here,
	pl,
	there,
} from "./__fixtures__/owner.js";
import {
	type App,
	call,
	limit,
	linesOf,
	linkedIn,
	newApp,
	newId,
	rawCall,
	runningThread,
	statusOf,
	type Told,
	thread,
	toolsOf,
} from "./__fixtures__/thread-calls.js";
import type { ToolClientLimits } from "./tool-clients.service.js";

vi.setConfig({ testTimeout: 60_000 });

let inside: string;
let outside: string;

/** Dispatch is paused for the whole file: an admitted turn stays queued and no agent runs. */
beforeAll(async () => {
	await bootOwnerApp();
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code" },
	});
	inside = (await pl.projectWithRepo("inside")).id;
	outside = (await pl.projectWithRepo("outside")).id;
}, 90_000);
afterAll(closeOwnerApp);
beforeEach(async () => {
	await clean();
	await prisma.job.deleteMany({});
	await prisma.investigation.deleteMany({});
});

const startOf = (over: object = {}) => ({
	requestId: newId(),
	title: "Look at the pool",
	text: "Why is it full?",
	...over,
});
const sendOf = (id: string, over: object = {}) => ({
	requestId: newId(),
	thread: id,
	text: "Also check the queue",
	...over,
});
const stopOf = (...threads: string[]) => ({ requestId: newId(), threads });
const denied = (reason: string, threadId: string | null, count = 1) => ({
	what: "denied",
	threadId,
	reason,
	count,
});

describe("the tools an app is offered", () => {
	it.each([
		{ name: "everything", limits: { level: "full-access" } },
		{ name: "only looking", limits: { scope: "view" } },
		{ name: "no project", limits: { projects: [] } },
	] satisfies { name: string; limits: Partial<ToolClientLimits> }[])(
		"are all eight when its limits allow $name, and only adding a project, start, send and stop aren't read-only",
		async ({ limits }) => {
			const app = await newApp(limits);
			const tools = await toolsOf(app);
			expect(
				tools.map((t) => [t.name, t.annotations?.readOnlyHint]).sort(),
			).toEqual([
				["pl_catalog", true],
				["pl_project_add", false],
				["pl_thread_list", true],
				["pl_thread_read", true],
				["pl_thread_send", false],
				["pl_thread_start", false],
				["pl_thread_stop", false],
				["pl_thread_wait", true],
			]);
		},
	);
});

describe("an app limited to one project", () => {
	/** Its own running threads, so that only the project keeps two of them from it. */
	async function three(app: App) {
		const own = { toolClientId: app.rowId };
		return {
			seen: await runningThread("Seen words", { ...own, repositoryId: inside }),
			other: await runningThread("Hidden other", { ...own, repositoryId: outside }),
			none: await runningThread("Hidden none", { ...own }),
		};
	}

	it("lists its threads and names its project, and no other thread or project", async () => {
		const app = await newApp({ projects: [inside] });
		const { seen } = await three(app);
		const listed = await call(app, "pl_thread_list");
		expect(linkedIn(listed.text)).toEqual([seen]);
		expect(listed.text).not.toContain("Hidden");
		const { text } = await call(app, "pl_catalog");
		expect(text).toContain(`Projects:\n- repo-inside: id ${inside}\n\n`);
		expect(text).not.toContain(outside);
	});

	it("reads, waits for and stops nothing of another project or of none, by its whole id", async () => {
		const app = await newApp({ projects: [inside] });
		const { seen, other, none } = await three(app);
		const answers: Told[] = [];
		for (const id of [other, none]) {
			answers.push(await call(app, "pl_thread_read", { thread: id }));
			answers.push(await call(app, "pl_thread_wait", { threads: [id] }));
			answers.push(await call(app, "pl_thread_stop", stopOf(id)));
		}
		expect(answers.map((a) => a.error)).toEqual(Array(6).fill("not_found"));
		const mixed = await call(app, "pl_thread_stop", stopOf(other, seen, none));
		expect(mixed.text.split("\n")[0]).toBe("1 stopped, 2 refused.");
		expect([...answers, mixed].filter((a) => a.text.includes("Hidden"))).toEqual([]);
		expect(await Promise.all([seen, other, none].map(statusOf))).toEqual([
			"cancelled",
			"running",
			"running",
		]);
	});

	it("is told not_found for a new send to another project's thread and to one with none, leaving nothing", async () => {
		const app = await newApp({ projects: [inside] });
		const other = await thread("Hidden other", { repositoryId: outside });
		const none = await thread("Hidden none");
		const before = await everything();
		const answers = [
			await call(app, "pl_thread_send", sendOf(other)),
			await call(app, "pl_thread_send", sendOf(none)),
		];
		expect(answers.map((a) => a.error)).toEqual(["not_found", "not_found"]);
		expect(answers.filter((a) => a.text.includes("Hidden"))).toEqual([]);
		expect(await everything()).toEqual(before);
	});

	it("reads no use counted over every project in the catalog, where an app with all projects does", async () => {
		const used = "Used in the last 7 days:";
		const said = async (projects: string[] | null) => {
			const { error, text } = await call(await newApp({ projects }), "pl_catalog", { agent: "claude-code" });
			return [error, text.includes("- claude-code ("), text.includes(used)];
		};
		expect(await said(null)).toEqual([null, true, true]);
		expect(await said([inside])).toEqual([null, true, false]);
	});

	it("loses a project at its next call when the person takes it away", async () => {
		const app = await newApp({ projects: [inside, outside] });
		const { seen, other } = await three(app);
		const first = await call(app, "pl_thread_list");
		expect(linkedIn(first.text).sort()).toEqual([seen, other].sort());
		const set = first.text.match(/set `([^`]+)`/)?.[1];
		expect(set).toEqual(expect.any(String));

		await limit(app, { projects: [inside] });
		const bySet = await call(app, "pl_thread_stop", { requestId: newId(), set });
		expect(linkedIn(bySet.text)).toEqual([seen]);
		expect(bySet.text).not.toContain("Hidden");
		const answers = [
			await call(app, "pl_thread_read", { thread: other }),
			await call(app, "pl_thread_wait", { threads: [other] }),
			await call(app, "pl_thread_stop", stopOf(other)),
			await call(app, "pl_thread_send", sendOf(other)),
		];
		expect(answers.map((a) => a.error)).toEqual(Array(4).fill("not_found"));
		expect(linkedIn((await call(app, "pl_thread_list")).text)).toEqual([seen]);
		expect((await call(app, "pl_catalog")).text).not.toContain(outside);
		expect([await statusOf(seen), await statusOf(other)]).toEqual(["cancelled", "running"]);
	});
});

describe("a thread no list shows", () => {
	it("is not_found for a send by its whole id, leaving nothing: a side question, and one of a removed project", async () => {
		const app = await newApp();
		const side = await thread("Side words", { role: "side question" });
		const removed = await thread("Removed words", { repositoryId: outside });
		await prisma.repository.update({ where: { id: outside }, data: { removedAt: new Date() } });
		try {
			const before = await everything();
			const answers = [
				await call(app, "pl_thread_send", sendOf(side)),
				await call(app, "pl_thread_send", sendOf(removed)),
			];
			expect(answers.map((a) => a.error)).toEqual(["not_found", "not_found"]);
			expect(answers.filter((a) => a.text.includes("words"))).toEqual([]);
			expect(await everything()).toEqual(before);
		} finally {
			await prisma.withRemoved.repository.update({ where: { id: outside }, data: { removedAt: null } });
		}
	});
});

describe("a request repeated after its project was taken away", () => {
	it("still answers the thread's id for a start and a send, with no title or words, and does nothing", async () => {
		const app = await newApp({ projects: [inside] });
		const start = startOf({ project: inside, title: "Private title words", text: "Private start" });
		const [started = ""] = linkedIn((await call(app, "pl_thread_start", start)).text);
		const rested = await thread("Private resting title", { repositoryId: inside });
		const send = sendOf(rested, { text: "Private send" });
		expect(linkedIn((await call(app, "pl_thread_send", send)).text)).toEqual([rested]);

		await limit(app, { projects: [] });
		const before = await everything();
		const again = [
			await call(app, "pl_thread_start", start),
			await call(app, "pl_thread_send", send),
		];
		expect(again.map((a) => a.error)).toEqual([null, null]);
		expect(started).toHaveLength(36);
		expect(again[0]?.text).toContain(started);
		expect(again[1]?.text).toContain(rested);
		expect(again.filter((a) => a.text.includes("Private"))).toEqual([]);
		expect(await everything()).toEqual(before);
	});
});

describe("an app that may only look", () => {
	it("lists and reads", async () => {
		const app = await newApp({ scope: "view" });
		const id = await thread("Seen words");
		expect(linkedIn((await call(app, "pl_thread_list")).text)).toEqual([id]);
		const read = await call(app, "pl_thread_read", { thread: id });
		expect(read.error).toBeNull();
		expect(read.text).toContain(`${id.slice(0, 8)} "Seen words" · done`);
	});

	it("is told view_only for a start, a send and a stop of its own threads, leaving nothing", async () => {
		const app = await newApp({ scope: "view" });
		const id = await thread("Seen words");
		const mine = { toolClientId: app.rowId };
		const own = await runningThread("Own words", mine);
		const second = await runningThread("Own second", mine);
		const before = await everything();
		expect((await call(app, "pl_thread_start", startOf())).error).toBe("view_only");
		expect((await call(app, "pl_thread_send", sendOf(id))).error).toBe("view_only");
		const stops = [
			await call(app, "pl_thread_stop", stopOf(own)),
			await call(app, "pl_thread_stop", stopOf(own, second)),
		];
		expect(stops.map((s) => [s.isError, s.error])).toEqual([
			[true, "view_only"],
			[true, "view_only"],
		]);
		expect(await everything()).toEqual(before);
	});

	it("is told of each thread when it stops one of its own together with one out of reach", async () => {
		const app = await newApp({ scope: "view", projects: [inside] });
		const own = await runningThread("Own words", {
			toolClientId: app.rowId,
			repositoryId: inside,
		});
		const hidden = await runningThread("Hidden none", { toolClientId: app.rowId });
		const told = await call(app, "pl_thread_stop", stopOf(own, hidden));
		expect([told.isError, ...told.text.split("\n")]).toEqual([
			false,
			"2 refused.",
			`- refused · No thread "${hidden}" that you can read.`,
			`- refused · ${own.slice(0, 8)} "Own words" ${running.pageOrigin}/threads/${own} · The user lets you look, not change anything.`,
		]);
		expect([await statusOf(own), await statusOf(hidden)]).toEqual(["running", "running"]);
	});

	it("is told view_only for a stop of a thread it didn't start, with that one denied line, and the thread runs on", async () => {
		const app = await newApp({ scope: "view" });
		const persons = await runningThread("The person's own");
		const told = await call(app, "pl_thread_stop", stopOf(persons));
		expect([told.isError, told.error]).toEqual([true, "view_only"]);
		expect(await linesOf(app)).toEqual([denied("view_only", persons)]);
		expect(await statusOf(persons)).toBe("running");
	});

	it("reads in the catalog that it may start none, where a working app reads how many", async () => {
		const closed = "The user turned off starting threads for agents.";
		const open = "Threads running: 0 of 4, so 4 more may start now.";
		const said = async (scope: "view" | "work") => {
			const { text } = await call(await newApp({ scope }), "pl_catalog");
			return [text.includes(closed), text.includes(open)];
		};
		expect(await said("view")).toEqual([true, false]);
		expect(await said("work")).toEqual([false, true]);
	});
});

describe("an app's activity", () => {
	it("has one read line per thread read, counting repeats, and none for a list or a wait", async () => {
		const app = await newApp();
		const [a, b, c] = [await thread("One"), await thread("Two"), await thread("Three")];
		await call(app, "pl_thread_list");
		await call(app, "pl_thread_wait", { threads: [c] });
		for (const id of [a, b, a]) {
			advance(1_000);
			expect((await call(app, "pl_thread_read", { thread: id })).error).toBeNull();
		}
		const lines = await linesOf(app);
		expect(lines).toHaveLength(2);
		expect(lines).toEqual(
			expect.arrayContaining([
				{ what: "read", threadId: a, reason: null, count: 2 },
				{ what: "read", threadId: b, reason: null, count: 1 },
			]),
		);
	});

	it("names each thread one stop ended", async () => {
		const app = await newApp();
		const own = { toolClientId: app.rowId };
		const ids = [await runningThread("One", own), await runningThread("Two", own)];
		const resting = await thread("Three", own);
		await call(app, "pl_thread_stop", stopOf(...ids, resting));
		const lines = await linesOf(app);
		expect(lines.map((l) => l.threadId).sort()).toEqual([...ids].sort());
		expect(lines.map((l) => [l.what, l.reason, l.count])).toEqual([
			["stopped", null, 1],
			["stopped", null, 1],
		]);
	});

	it("has a denied line with its reason for a start, a send and a stop refused as view_only", async () => {
		const app = await newApp({ scope: "view" });
		const id = await thread("Seen words");
		const own = await runningThread("Own words", { toolClientId: app.rowId });
		await call(app, "pl_thread_start", startOf());
		advance(1_000);
		await call(app, "pl_thread_send", sendOf(id));
		advance(1_000);
		await call(app, "pl_thread_stop", stopOf(own));
		expect(await linesOf(app)).toEqual([
			denied("view_only", null),
			denied("view_only", id),
			denied("view_only", own),
		]);
	});

	it("has a denied line for a start and a send above its level", async () => {
		const app = await newApp({ level: "auto" });
		const id = await thread("Seen words", { accessLevel: "full-access" });
		const start = await call(app, "pl_thread_start", startOf({ permission: "full-access" }));
		advance(1_000);
		const send = await call(app, "pl_thread_send", sendOf(id));
		expect([start.error, send.error]).toEqual(["above_level", "above_level"]);
		expect(await linesOf(app)).toEqual([
			denied("above_level", null),
			denied("above_level", id),
		]);
	});

	it.each([
		{ tool: "pl_thread_read", args: (id: string) => ({ thread: id }) },
		{ tool: "pl_thread_wait", args: (id: string) => ({ threads: [id] }) },
		{ tool: "pl_thread_send", args: (id: string) => sendOf(id) },
		{ tool: "pl_thread_stop", args: (id: string) => stopOf(id) },
	])(
		"has one denied line for a $tool of a thread out of its reach, which never names it",
		async ({ tool, args }) => {
			const app = await newApp({ projects: [inside] });
			const other = await runningThread("Hidden other", {
				repositoryId: outside,
				toolClientId: app.rowId,
			});
			expect((await call(app, tool, args(other))).error).toBe("not_found");
			expect(await linesOf(app)).toEqual([denied("not_found", null)]);
			const shown = await api("GET", `/tool-clients/apps/${app.rowId}/activity`);
			expect(shown.status).toBe(200);
			expect(JSON.stringify(shown.body)).not.toContain(other);
			expect(JSON.stringify(shown.body)).not.toContain("Hidden");
		},
	);
});

describe("a wait held open", () => {
	it("is answered 401 within a second of the person's Disconnect", async () => {
		const app = await newApp();
		const id = await runningThread("Still working");
		let answered = false;
		const held = rawCall(app, "pl_thread_wait", { threads: [id] }).then((reply) => {
			answered = true;
			return { status: reply.status, at: performance.now() };
		});
		await new Promise((r) => setTimeout(r, 1_500));
		expect(answered).toBe(false);
		expect((await disconnect(app.rowId)).status).toBe(200);
		const off = performance.now();
		const { status, at } = await held;
		expect(status).toBe(401);
		expect(at - off).toBeLessThan(1_000);
	});
});

describe("who started a thread", () => {
	it("me lists the app's own only, user leaves out every app's, and anyone lists all", async () => {
		const app = await newApp();
		const other = await newApp({}, "Codex");
		const [mine = ""] = linkedIn((await call(app, "pl_thread_start", startOf())).text);
		const [theirs = ""] = linkedIn((await call(other, "pl_thread_start", startOf())).text);
		const persons = await thread("The person's own");
		const listed = async (startedBy: string) =>
			linkedIn((await call(app, "pl_thread_list", { startedBy })).text).sort();
		expect(await listed("me")).toEqual([mine]);
		expect(await listed("user")).toEqual([persons]);
		expect(await listed("anyone")).toEqual([mine, theirs, persons].sort());
	});
});

describe("a thread's link", () => {
	it("opens at the address the app came through: localhost for one, the HTTPS origin for the other", async () => {
		const id = await thread("Seen words");
		const [near, far] = [await newApp(), await newApp({}, "Codex", there)];
		const linkFor = async (app: App) =>
			(await call(app, "pl_thread_list")).text.match(/https?:\S+/g);
		expect(await linkFor(near)).toEqual([`${running.pageOrigin}/threads/${id}`]);
		expect(await linkFor(far)).toEqual([`${HTTPS_ORIGIN}/threads/${id}`]);
	});
});

describe("what the person runs to connect an app", () => {
	const setup = async (kind: string) =>
		(await api("GET", `/tool-clients/setup?kind=${kind}&address=local`)).body;

	it("adds then signs in for Claude Code, adds alone for Codex, and is null for another app", async () => {
		const url = `http://localhost:${here.port}/mcp`;
		expect(await setup("claude-code")).toEqual({
			url,
			add: `claude mcp add --scope user --transport http prismalens-threads ${url}\nclaude mcp login prismalens-threads`,
			signIn: "claude mcp login prismalens-threads",
		});
		expect(await setup("codex")).toEqual({
			url,
			add: `codex mcp add prismalens-threads --url ${url}`,
			signIn: "codex mcp login prismalens-threads",
		});
		expect(await setup("other")).toEqual({ url, add: null, signIn: null });
	});
});

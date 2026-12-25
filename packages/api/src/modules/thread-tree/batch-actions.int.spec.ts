// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { batchHelpers } from "../../../test/scenarios/support/thread-batch.js";
import { toolClient } from "../../../test/scenarios/support/tool-client.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp({ mcp: true });
const { db, ok, thread, row, clear } = batchHelpers(pl);

/** The project the caller and its targets share, so it can read them; and one it is not in. */
let project = "";
let elsewhere = "";
const addProject = async () =>
	(await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: pl.localRepo(randomUUID().slice(0, 8)) } })).id;
beforeAll(async () => {
	await pl.boot();
	project = await addProject();
	elsewhere = await addProject();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
}, 30_000);
beforeEach(clear);

const ACTIONS = ["stop", "settle", "archive", "delete"] as const;
type Action = (typeof ACTIONS)[number];

async function setting(agentsStartThreads: "allow" | "ask" | "never") {
	const value = JSON.stringify({ agentsStartThreads, children: 4, perTree: 10, turnsPerDay: 200 });
	await (await db()).setting.upsert({ where: { key: "threads.tree" }, create: { key: "threads.tree", value }, update: { value } });
}

const caller = (accessLevel: string, data: Record<string, unknown> = {}) =>
	thread({ status: "running", title: "caller", accessLevel, repositoryId: project, ...data });
const target = (action: Action, data: Record<string, unknown> = {}) =>
	thread({ status: action === "stop" ? "running" : "completed", title: "target", repositoryId: project, ...data });
const changed = async (action: Action, id: string) => {
	const r = await row(id);
	if (action === "stop") return r?.status === "cancelled";
	if (action === "settle") return r?.settledAt != null;
	if (action === "archive") return r?.archivedAt != null;
	return r?.deleteAt != null;
};
const call = async (callerId: string, args: Record<string, unknown>) =>
	(await toolClient(pl, callerId))("pl_thread_batch", { reason: "asked", requestId: randomUUID(), ...args });

async function asks(threadId: string) {
	const rows = await (await db()).toolAsk.findMany({ where: { threadId } });
	return rows.map((r) => ({ askId: r.askId, ...(JSON.parse(r.ask) as { detail: string; permission: { options: { name: string }[] } }) }));
}
const answer = (threadId: string, askId: string, decision: "approve" | "deny") =>
	ok(`${threadPath(threadId)}/asks/${askId}`, { answer: { kind: "permission", decision } });
const actionState = async (callerId: string) =>
	(await (await db()).pendingAction.findFirst({ where: { callerId } }))?.state;
const settled = (callerId: string, state: string) =>
	eventually(() => actionState(callerId), (s) => s === state, `the action to be ${state}`);

/** A job whose stored payload is what says who waits on the run. */
const job = async (investigationId: string, payload: object) =>
	(await db()).job.create({ data: { investigationId, payload: JSON.stringify(payload), status: "succeeded" } });

describe.each(ACTIONS)("pl_thread_batch %s", (action) => {
	it.each(["supervised", "auto-edits", "auto"])("opens one Allow once or Deny card at %s, despite the allow setting and a chain allowance", async (level) => {
		await setting("allow");
		const me = await caller(level);
		await (await db()).treeAllowance.create({ data: { rootId: me.id, grantedBy: "host" } });
		const t = await target(action);

		const res = await call(me.id, { action, threads: [t.id] });

		expect([res.isError, res.value.status]).toEqual([false, "pending_approval"]);
		const cards = await asks(me.id);
		expect(cards.map((c) => c.permission.options.map((o) => o.name))).toEqual([["Allow once", "Deny"]]);
		expect(await changed(action, t.id)).toBe(false);
	});

	it("runs at once at full-access, with no card", async () => {
		await setting("ask");
		const me = await caller("full-access");
		const t = await target(action);

		const res = await call(me.id, { action, threads: [t.id] });

		expect([res.isError, res.value.status === "pending_approval"]).toEqual([false, false]);
		expect(await changed(action, t.id)).toBe(true);
		expect(await asks(me.id)).toEqual([]);
	});
});

describe("pl_thread_batch approval", () => {
	it("shows the count on the card and applies the set counted at the call", async () => {
		const me = await caller("supervised");
		const under = { parentId: me.id, rootId: me.id, depth: 1 };
		const mine = await Promise.all(Array.from({ length: 7 }, () => target("archive", under)));
		await call(me.id, { action: "archive", filter: { startedByMe: true } });
		const [card] = await asks(me.id);
		expect(card?.detail).toMatch(/\b7\b/);
		const late = await target("archive", under);

		await answer(me.id, card!.askId, "approve");
		await settled(me.id, "done");

		expect(await Promise.all(mine.map((t) => changed("archive", t.id)))).toEqual(Array(7).fill(true));
		expect(await changed("archive", late.id)).toBe(false);
	});

	it("changes nothing when denied", async () => {
		const me = await caller("supervised");
		const t = await target("delete");
		await call(me.id, { action: "delete", threads: [t.id] });
		const [card] = await asks(me.id);

		await answer(me.id, card!.askId, "deny");
		await settled(me.id, "denied");

		expect(await changed("delete", t.id)).toBe(false);
	});

	it.each(["supervised", "full-access"])("refuses an unattended run at %s with no card", async (level) => {
		await setting("allow");
		const me = await caller(level);
		await job(me.id, { unattended: true });
		const t = await target("archive");

		const res = await call(me.id, { action: "archive", threads: [t.id] });

		expect([res.isError, await asks(me.id), await changed("archive", t.id)]).toEqual([true, [], false]);
	});

	it("opens a card at full-access when the run waits for asks", async () => {
		const me = await caller("full-access");
		await job(me.id, { waitForAsks: true });
		const t = await target("archive");

		const res = await call(me.id, { action: "archive", threads: [t.id] });

		expect([res.value.status, (await asks(me.id)).length, await changed("archive", t.id)]).toEqual(["pending_approval", 1, false]);
	});

	it.each(["supervised", "full-access"])("is still shown and behaves the same at %s when agents may never start threads", async (level) => {
		await setting("never");
		const me = await caller(level);
		const t = await target("archive");

		const res = await call(me.id, { action: "archive", threads: [t.id] });

		const full = level === "full-access";
		expect([res.isError, (await asks(me.id)).length, await changed("archive", t.id)]).toEqual([false, full ? 0 : 1, full]);
	});
});

describe("pl_thread_batch delete of threads with waiting messages", () => {
	async function cardFor(items: { editId?: string }[]) {
		const me = await caller("supervised");
		const t = await target("delete");
		for (const item of items)
			await (await db()).queueItem.create({
				data: { id: randomUUID(), investigationId: t.id, senderKind: "person", text: "and the logs", ...item },
			});
		await call(me.id, { action: "delete", threads: [`/threads/${t.id}`] });
		const [card] = await asks(me.id);
		return (card?.detail ?? "").split("\n").filter((l) => /waiting|unfinished/.test(l));
	}

	it.each<[string, { editId?: string }[], string[]]>([
		["one waiting, being edited", [{ editId: randomUUID() }], ["1 message is still waiting and will be deleted", "1 unfinished edit will be lost"]],
		["two waiting, both being edited", [{ editId: randomUUID() }, { editId: randomUUID() }], ["2 messages are still waiting and will be deleted", "2 unfinished edits will be lost"]],
		["two waiting, none being edited", [{}, {}], ["2 messages are still waiting and will be deleted"]],
		["none waiting", [], []],
	])("says so on the card the person sees (%s)", async (_name, items, lines) => {
		expect((await cardFor(items)).map((l) => l.replace(/\.$/, ""))).toEqual(lines);
	});
});

describe("pl_thread_batch targets", () => {
	it("resolves a link and `starter`", async () => {
		const parent = await target("archive");
		const me = await caller("full-access", { parentId: parent.id, rootId: parent.id, depth: 1 });
		const linked = await target("archive");

		await call(me.id, { action: "archive", threads: ["starter", `/threads/${linked.id}`] });

		expect([await changed("archive", parent.id), await changed("archive", linked.id)]).toEqual([true, true]);
	});

	it("never takes the caller, named by a filter it matches", async () => {
		const me = await caller("full-access", { title: "pool work", status: "completed" });
		const other = await target("delete", { title: "pool notes" });

		await call(me.id, { action: "delete", filter: { search: "pool" } });

		expect([await changed("delete", other.id), await changed("delete", me.id)]).toEqual([true, false]);
	});

	it.each(["a thread in another project", "an unknown id"])("answers not_found for %s, and changes none of the set", async (which) => {
		const me = await caller("full-access");
		const t = await target("archive");
		const foreign = await target("archive", { repositoryId: elsewhere });
		const unreadable = which === "an unknown id" ? randomUUID() : foreign.id;

		const res = await call(me.id, { action: "archive", threads: [t.id, unreadable] });

		expect([res.isError, res.value.error]).toEqual([true, "not_found"]);
		expect([await changed("archive", t.id), await changed("archive", foreign.id)]).toEqual([false, false]);
	});

	it("does nothing twice for a retried requestId that ran", async () => {
		const me = await caller("full-access");
		const t = await target("archive");
		const tool = await toolClient(pl, me.id);
		const args = { action: "archive", threads: [t.id], reason: "asked", requestId: "same" };
		const first = await tool("pl_thread_batch", args);
		expect(await changed("archive", t.id)).toBe(true);
		await (await db()).investigation.update({ where: { id: t.id }, data: { archivedAt: null } });

		expect(await tool("pl_thread_batch", args)).toEqual(first);
		expect(await changed("archive", t.id)).toBe(false);
		expect(await (await db()).threadBatch.count()).toBe(1);
	});

	it("opens one card for a retried requestId that waits", async () => {
		const me = await caller("supervised");
		const t = await target("archive");
		const tool = await toolClient(pl, me.id);
		const args = { action: "archive", threads: [t.id], reason: "asked", requestId: "same" };

		const first = await tool("pl_thread_batch", args);
		const second = await tool("pl_thread_batch", args);

		expect(second).toEqual(first);
		expect((await asks(me.id)).length).toBe(1);
	});
});

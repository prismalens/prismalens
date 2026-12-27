// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { executeTool, resultValue } from "../../src/integrations/harness/index.js";
import type { AttentionEvents, SearchMessages, ThreadLinks } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { batchHelpers, outcomes, type ThreadData } from "./support/thread-batch.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp({ mcp: true });
const { db, send, count, apply, undo, run, thread, row, feedIds, clear } = batchHelpers(pl);

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
}, 30_000);
beforeEach(clear);

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const child = (parent: string, data: ThreadData = {}) =>
	thread({ parentId: parent, rootId: parent, depth: 1, ...data });
const sorted = (...ids: string[]) => [...ids].sort();
const status = async (id: string) => (await row(id))?.status;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });

/** A repo whose main is pushed to a bare remote, and a worktree of it. */
function worktree(name: string) {
	const repo = pl.localRepo(`${name}-${randomUUID().slice(0, 6)}`);
	const bare = `${repo}.git`;
	execFileSync("git", ["init", "-q", "--bare", bare]);
	git(repo, "remote", "add", "origin", bare);
	git(repo, "push", "-q", "origin", "main");
	const dir = `${repo}-wt`;
	git(repo, "worktree", "add", "-q", "-b", name, dir);
	return dir;
}

const workspace = (layout: "single" | "in_place", dir: string) =>
	JSON.stringify({
		layout,
		cwd: dir,
		repos: [{ name: "repo", dir, sourceKind: "folder", url: dir, subPath: null, connectionId: null, head: "0".repeat(40), branch: "main", services: [] }],
	});

describe("POST /threads/batch/count", () => {
	it.each([
		["both ids and a filter", { action: "archive", ids: [randomUUID()], filter: { archived: false } }],
		["an empty filter", { action: "archive", filter: {} }],
		["neither ids nor a filter", { action: "archive" }],
	])("answers 400 for %s", async (_name, body) => {
		expect((await send("/threads/batch/count", body)).status).toBe(400);
	});

	it("answers 403 to a view-only device on count, apply and undo, and changes nothing", async () => {
		const target = await thread();
		const counted = await count("archive", { ids: [target.id] });
		const link = await createPairingLink(prismaPairingStore(await db()), { label: "view-only", scopes: [READ_SCOPE] });
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "view-only" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] as string;
		const asViewer = async (path: string, body: unknown) =>
			(await fetch(`${pl.url}/api${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: pl.url, cookie },
				body: JSON.stringify(body),
			})).status;

		expect([
			await asViewer("/threads/batch/count", { action: "archive", ids: [target.id] }),
			await asViewer(`/threads/batch/${counted.batchId}/apply`, {}),
		]).toEqual([403, 403]);
		expect((await row(target.id))?.archivedAt).toBeNull();

		await apply(counted.batchId);
		expect(await asViewer(`/threads/batch/${counted.batchId}/undo`, {})).toBe(403);
		expect((await row(target.id))?.archivedAt != null).toBe(true);
	});

	it("takes only threads that meet every filter condition", async () => {
		const repo = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: pl.localRepo(randomUUID().slice(0, 8)) } });
		const base = { repositoryId: repo.id, title: "pool drain", createdAt: ago(48 * HOUR) };
		const hit = await thread(base);
		const otherTitle = await thread({ ...base, title: "slow checkout" });
		const otherRepo = await thread({ ...base, repositoryId: null });
		const busy = await thread({ ...base, createdAt: new Date() });
		const archived = await thread({ ...base, archivedAt: ago(HOUR) });

		const counted = await count("archive", {
			filter: { repositoryId: repo.id, search: "pool", archived: false, quietSince: ago(24 * HOUR).toISOString() },
		});

		expect(counted.threads).toBe(1);
		expect(outcomes(await apply(counted.batchId))).toEqual({ [hit.id]: "done" });
		expect(await Promise.all([otherTitle, otherRepo, busy].map(async (t) => (await row(t.id))?.archivedAt))).toEqual([null, null, null]);
		expect((await row(archived.id))?.archivedAt).toEqual(archived.archivedAt);
	});

	it("names what a delete would take: the named threads, the running ones, and dirty or unpushed worktrees only", async () => {
		const dirty = worktree("dirty");
		writeFileSync(join(dirty, "scratch.txt"), "x");
		const unpushed = worktree("unpushed");
		writeFileSync(join(unpushed, "new.txt"), "x");
		git(unpushed, "add", ".");
		git(unpushed, "commit", "-q", "-m", "local only");
		const clean = worktree("clean");
		const own = join(pl.workspace, `own-${randomUUID().slice(0, 6)}`);
		mkdirSync(own);
		git(own, "init", "-q");
		writeFileSync(join(own, "mine.txt"), "x");

		const root = await thread({ workspace: workspace("single", dirty) });
		const a = await thread({ status: "running", title: "Runner", workspace: workspace("single", unpushed) });
		const tidy = await thread({ workspace: workspace("single", clean) });
		const mine = await thread({ workspace: workspace("in_place", own) });

		const counted = await count("delete", { ids: [root.id, a.id, tidy.id, mine.id] });

		expect({ ...counted, batchId: null, worktrees: [...counted.worktrees].sort((x, y) => x.reason.localeCompare(y.reason)) }).toEqual({
			batchId: null,
			action: "delete",
			threads: 4,
			sideQuestions: 0,
			waiting: 0,
			editing: 0,
			running: 1,
			runningThreads: [{ id: a.id, title: "Runner" }],
			subagents: 0,
			worktrees: [
				{ dir: unpushed, reason: "1 commit not pushed" },
				{ dir: dirty, reason: "1 uncommitted file" },
			],
		});

		const result = await apply(counted.batchId);
		const { ThreadBatchService } = await import("../../src/threads/thread-batch.service.js");
		await pl.resolve<InstanceType<typeof ThreadBatchService>>(ThreadBatchService)?.purge(new Date(Date.parse(result.undoUntil as string) + 1));

		expect(await row(root.id)).toBeNull();
		expect([existsSync(join(dirty, "scratch.txt")), existsSync(join(unpushed, "new.txt")), existsSync(join(own, "mine.txt"))]).toEqual([true, true, true]);
	});
});

describe("the counted set", () => {
	it("leaves a thread that started matching after the count untouched", async () => {
		const first = await thread({ title: "batch-mark one" });
		const counted = await count("archive", { filter: { search: "batch-mark" } });
		const late = await thread({ title: "batch-mark two" });

		const result = await apply(counted.batchId);

		expect(outcomes(result)).toEqual({ [first.id]: "done" });
		expect((await row(late.id))?.archivedAt).toBeNull();
	});

	it("returns the first result when a batch is applied twice, and changes nothing", async () => {
		const t = await thread();
		const counted = await count("archive", { ids: [t.id] });
		const first = await apply(counted.batchId);
		const at = (await row(t.id))?.archivedAt;
		await new Promise((r) => setTimeout(r, 20));

		expect(await apply(counted.batchId)).toEqual(first);
		expect((await row(t.id))?.archivedAt).toEqual(at);
	});

	it("does not archive again when an undone batch is applied again", async () => {
		const t = await thread();
		const counted = await count("archive", { ids: [t.id] });
		const first = await apply(counted.batchId);
		await undo(counted.batchId);

		expect(await apply(counted.batchId)).toEqual(first);
		expect((await row(t.id))?.archivedAt).toBeNull();
	});
});

describe("stop with filter.startedBy", () => {
	it("stops only the live threads that agent started and its stoppable running sub-agents", async () => {
		const starter = await thread({ status: "running" });
		const live = await child(starter.id, { status: "running" });
		const ended = await child(starter.id);
		const fork = await thread({ parentId: starter.id, role: "fork", status: "running" });
		const side = await thread({ parentId: starter.id, role: "side question", status: "running" });
		const grandchild = await child(live.id, { status: "running" });
		for (const [sessionId, canCancel, state] of [["sub-yes", true, "running"], ["sub-no", false, "running"], ["sub-over", true, "completed"]] as const)
			await (await db()).subagentSession.create({ data: { threadId: starter.id, sessionId, title: sessionId, task: "t", state, canCancel } });
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		const cancel = vi.spyOn(pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!, "cancelSubagent").mockReturnValue(true);
		try {
			const counted = await count("stop", { filter: { startedBy: starter.id } });
			expect([counted.threads, counted.subagents]).toEqual([1, 1]);

			const result = await apply(counted.batchId);

			expect(result.outcomes.map((o) => [o.id, o.sessionId ?? null, o.outcome]).sort()).toEqual(
				[[live.id, null, "done"], [starter.id, "sub-yes", "done"]].sort(),
			);
			expect(result.undoUntil).toBeNull();
			expect(cancel.mock.calls).toEqual([[starter.id, "sub-yes"]]);
			const statuses = await Promise.all([starter, live, ended, fork, side, grandchild].map((t) => status(t.id)));
			expect(statuses).toEqual(["running", "cancelled", "completed", "running", "running", "running"]);
		} finally {
			cancel.mockRestore();
		}
	});

	it("leaves forks and side questions out of every action, not only stop", async () => {
		const starter = await thread();
		const own = await child(starter.id);
		await thread({ parentId: starter.id, role: "fork" });
		await thread({ parentId: starter.id, role: "side question" });

		const counted = await count("archive", { filter: { startedBy: starter.id } });

		expect(outcomes(await apply(counted.batchId))).toEqual({ [own.id]: "done" });
	});
});

describe("stop, archive and settle outcomes", () => {
	it("skips a thread that ended between count and stop, stops the rest, and refuses Undo with 409", async () => {
		const a = await thread({ status: "running" });
		const b = await thread({ status: "running" });
		const counted = await count("stop", { ids: [a.id, b.id] });
		await (await db()).thread.update({ where: { id: a.id }, data: { status: "completed" } });

		const result = await apply(counted.batchId);

		expect(outcomes(result)).toEqual({ [a.id]: "skipped: It is not running.", [b.id]: "done" });
		expect([result.done, result.undoUntil]).toEqual([1, null]);
		expect([await status(a.id), await status(b.id)]).toEqual(["completed", "cancelled"]);
		expect((await send(`/threads/batch/${counted.batchId}/undo`, {})).status).toBe(409);
		expect(await status(b.id)).toBe("cancelled");
	});

	it("refuses to archive a live thread, skips an archived one and archives the rest", async () => {
		const live = await thread({ status: "running" });
		const pending = await thread({ status: "pending" });
		const old = await thread({ archivedAt: ago(HOUR) });
		const idle = await thread();

		const result = await run("archive", [live.id, pending.id, old.id, idle.id]);

		const refused = "refused: Stop the thread before you archive it.";
		expect({ ...outcomes(result), [old.id]: result.outcomes.find((o) => o.id === old.id)?.outcome }).toEqual({
			[live.id]: refused,
			[pending.id]: refused,
			[old.id]: "skipped",
			[idle.id]: "done",
		});
		expect(result.done).toBe(1);
		expect([(await row(live.id))?.archivedAt, await status(live.id)]).toEqual([null, "running"]);
		expect((await row(old.id))?.archivedAt).toEqual(old.archivedAt);
		expect((await row(idle.id))?.archivedAt != null).toBe(true);
		await undo(result.batchId);
		expect([(await row(idle.id))?.archivedAt, (await row(old.id))?.archivedAt]).toEqual([null, old.archivedAt]);
	});

	it("stops live threads before settling, skips settled ones and keeps their settledAt through Undo", async () => {
		const live = await thread({ status: "running" });
		const idle = await thread();
		const settled = await thread({ settledAt: ago(HOUR), lastActivityAt: ago(2 * HOUR), updatedAt: ago(2 * HOUR) });

		const result = await run("settle", [live.id, idle.id, settled.id]);

		expect({ ...outcomes(result), [settled.id]: result.outcomes.find((o) => o.id === settled.id)?.outcome }).toEqual({
			[live.id]: "done",
			[idle.id]: "done",
			[settled.id]: "skipped",
		});
		expect(await status(live.id)).toBe("cancelled");
		expect([(await row(live.id))?.settledAt != null, (await row(idle.id))?.settledAt != null]).toEqual([true, true]);
		expect((await row(settled.id))?.settledAt).toEqual(settled.settledAt);

		expect(await undo(result.batchId)).toEqual({ batchId: result.batchId, restored: 2 });
		expect([(await row(live.id))?.settledAt, (await row(idle.id))?.settledAt, (await row(settled.id))?.settledAt]).toEqual([null, null, settled.settledAt]);
	});
});

describe("delete", () => {
	it("hides the threads and their side questions at once but removes nothing, and purges them after the deadline", async () => {
		const { attachmentsDir } = await import("../../src/threads/runs/attachments.service.js");
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const root = await thread();
		const own = await child(root.id);
		const deep = await child(own.id);
		const fork = await thread({ parentId: root.id, role: "fork" });
		const side = await thread({ parentId: deep.id, role: "side question" });
		const bystander = await thread();
		const runningId = await pl.startChat(`Look into books fake-session:live ${hold}`);
		try {
			await eventually(() => status(runningId), (s) => s === "running", "the held run", 20_000);
			await (await db()).thread.update({ where: { id: runningId }, data: { parentId: deep.id, rootId: root.id, depth: 3 } });
			const folder = join(pl.workspace, `kept-${hold}`);
			mkdirSync(folder);
			writeFileSync(join(folder, "f.txt"), "x");
			const prisma = await db();
			await prisma.thread.update({ where: { id: own.id }, data: { workspace: workspace("in_place", folder) } });
			await prisma.threadEvent.create({ data: { threadId: own.id, seq: 0, branchId: "run", event: JSON.stringify({ kind: "agent_step", text: "Done." }) } });
			const file = await prisma.attachment.create({ data: { threadId: own.id, name: "a.txt", mimeType: "text/plain", size: 1, sha256: "x" } });
			mkdirSync(attachmentsDir(), { recursive: true });
			writeFileSync(join(attachmentsDir(), file.id), "x");
			await prisma.job.create({ data: { threadId: own.id, payload: "{}", status: "succeeded" } });
			await prisma.toolAsk.create({ data: { askId: randomUUID(), threadId: own.id, ask: "{}", status: "closed" } });
			await prisma.composerDraft.create({ data: { scope: `thread:${own.id}`, body: "{}" } });
			const all = [root.id, own.id, deep.id, fork.id, side.id, runningId];
			const left = async () => ({
				threads: await prisma.thread.count({ where: { id: { in: all } } }),
				events: await prisma.threadEvent.count({ where: { threadId: own.id } }),
				attachments: await prisma.attachment.count({ where: { threadId: own.id } }),
				file: existsSync(join(attachmentsDir(), file.id)),
				jobs: await prisma.job.count({ where: { threadId: own.id } }),
				asks: await prisma.toolAsk.count({ where: { threadId: own.id } }),
				drafts: await prisma.composerDraft.count({ where: { scope: `thread:${own.id}` } }),
				folder: existsSync(join(folder, "f.txt")),
			});
			const before = await left();
			expect(before).toEqual({ threads: 6, events: 1, attachments: 1, file: true, jobs: 1, asks: 1, drafts: 1, folder: true });
			expect(await feedIds()).toContain(root.id);

			const counted = await count("delete", { ids: all.filter((id) => id !== side.id) });
			expect([counted.threads, counted.sideQuestions, counted.running]).toEqual([5, 1, 1]);
			const result = await apply(counted.batchId);

			expect(await feedIds()).toEqual([bystander.id]);
			expect(await left()).toEqual(before);
			expect(await status(runningId)).toBe("running");

			const { ThreadBatchService } = await import("../../src/threads/thread-batch.service.js");
			const batches = pl.resolve<InstanceType<typeof ThreadBatchService>>(ThreadBatchService)!;
			const deadline = Date.parse(result.undoUntil as string);
			await batches.purge(new Date(deadline - 1_000));
			expect(await left()).toEqual(before);
			await batches.purge(new Date(deadline + 1));

			expect(await left()).toEqual({ threads: 0, events: 0, attachments: 0, file: false, jobs: 0, asks: 0, drafts: 0, folder: true });
			expect(await prisma.thread.count({ where: { OR: [{ rootId: root.id }, { parentId: { in: all } }] } })).toBe(0);
			expect(await feedIds()).toEqual([bystander.id]);
		} finally {
			releaseRun(hold, pl.fakeState);
			// Let the released run write its last events before the next test clears the table.
			await eventually(async () => await status(runningId), (s) => s !== "running" && s !== "pending", "the released run to end", 20_000);
		}
	});

	it("refuses a message to a deleted thread and its agent's starts, until Undo", async () => {
		const value = JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10, turnsPerDay: 200 });
		await (await db()).setting.create({ data: { key: "threads.tree", value } });
		const gone = await thread({ status: "running" });
		const kept = await thread({ status: "running" });
		const result = await run("delete", [gone.id]);
		const start = async (id: string) =>
			(await toolClient(pl, id))("pl_thread_start", { title: "Sub", brief: "Find why the pool is exhausted and report the cause.", workspace: { kind: "same_project_fresh" }, requestId: randomUUID() });
		const total = async () => (await db()).thread.count();

		const message = await send(`${threadPath(gone.id)}/messages`, { text: "hello" });
		const refused = await start(gone.id);

		expect([message.status, message.body.message]).toEqual([409, "This thread was deleted. Undo that first."]);
		expect(refused.value).toMatchObject({ error: "run_ended", message: "The user deleted this thread." });
		expect([refused.isError, await total()]).toEqual([true, 2]);
		expect((await start(kept.id)).isError).toBe(false);
		expect(await total()).toBe(3);
		expect((await undo(result.batchId)).restored).toBe(1);
		// Let the started thread end its turn before the next test clears the table.
		const started = await (await db()).thread.findFirstOrThrow({ where: { parentId: kept.id } });
		await eventually(() => status(started.id), (s) => s !== "running" && s !== "pending", "the started thread's turn to end", 20_000);
	});

	/** Each thread's two outcomes, one per client. */
	const perThread = (results: Parameters<typeof outcomes>[0][], ids: string[]) =>
		ids.map((id) => results.map((r) => outcomes(r)[id]).sort());
	const ONE_EACH = ["done", "skipped: It was already deleted."];

	async function twoClients() {
		const a = await thread();
		const b = await thread();
		const one = await count("delete", { ids: [a.id, b.id] });
		const two = await count("delete", { ids: [a.id, b.id] });
		return { a, b, one, two };
	}

	it("gives each thread to the first of two clients, and the loser's Undo restores 0", async () => {
		const { a, b, one, two } = await twoClients();

		const results = [await apply(one.batchId), await apply(two.batchId)];

		expect(perThread(results, [a.id, b.id])).toEqual([ONE_EACH, ONE_EACH]);
		expect(results.map((r) => r.done)).toEqual([2, 0]);
		expect((await undo(two.batchId)).restored).toBe(0);
		expect(await feedIds()).toEqual([]);
		expect((await undo(one.batchId)).restored).toBe(2);
		expect(await feedIds()).toEqual(sorted(a.id, b.id));
	});

	it("gives each thread to exactly one of two clients deleting at once", async () => {
		const { a, b, one, two } = await twoClients();

		const results = await Promise.all([apply(one.batchId), apply(two.batchId)]);

		expect(perThread(results, [a.id, b.id])).toEqual([ONE_EACH, ONE_EACH]);
	});

	it("archives and then deletes 2,000 threads in one call each, with 2,000 outcomes", async () => {
		const prisma = await db();
		const ids = Array.from({ length: 2_000 }, () => randomUUID());
		await prisma.thread.createMany({ data: ids.map((id) => ({ id, status: "completed", title: "bulk", lastTurnOutcome: "answered" })) });

		const archived = await run("archive", ids);
		expect([archived.outcomes.length, archived.done]).toEqual([2_000, 2_000]);
		expect(await prisma.thread.count({ where: { archivedAt: { not: null } } })).toBe(2_000);
		const deleted = await run("delete", ids);

		expect([deleted.outcomes.length, deleted.done]).toEqual([2_000, 2_000]);
		expect(await feedIds()).toEqual([]);
		expect((await pl.api<{ units: unknown[] }>("/threads/feed?limit=100&archived=true")).units).toEqual([]);
	}, 120_000);
});

describe("a deleted thread while Undo is open", () => {
	const remove = async (id: string) => run("delete", [id]);
	/** Two threads with the same fields: the first is deleted, the second stays. */
	const pair = async (data: ThreadData = {}) => [
		(await thread({ title: "lists-mark gone", ...data })).id,
		(await thread({ title: "lists-mark kept", ...data })).id,
	] as const;
	const unreadEvent = async (threadId: string) =>
		(await (await db()).attentionEvent.create({
			data: { threadId, kind: "finished", status: "completed", ordinal: 1, generation: 0, notify: true },
		})).id;
	const unique = (ids: string[]) => [...new Set(ids)].sort();

	it("leaves the attention events and unread count, and returns on Undo", async () => {
		const [gone, kept] = await pair();
		await unreadEvent(gone);
		await unreadEvent(kept);
		const listed = async () => {
			const page = await pl.api<AttentionEvents>("/attention/events?filter=unread&limit=50");
			return {
				events: unique(page.events.map((e) => e.threadId)),
				unread: page.unread,
			};
		};
		const both = sorted(gone, kept);
		expect(await listed()).toEqual({ events: both, unread: 2 });

		const result = await remove(gone);
		expect(await listed()).toEqual({ events: [kept], unread: 1 });

		await undo(result.batchId);
		expect(await listed()).toEqual({ events: both, unread: 2 });
	});

	it("tells the live stream that attention and threads changed, on delete and on Undo", async () => {
		const [gone, kept] = await pair();
		await unreadEvent(gone);
		await unreadEvent(kept);
		const { AttentionService } = await import("../../src/threads/attention/attention.service.js");
		const attention = pl.resolve<InstanceType<typeof AttentionService>>(AttentionService)!;
		const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
		// The scan records the fixtures first, so it has nothing of its own to announce afterwards.
		await attention.scan();
		await attention.scan();
		await pause(1_500);

		const stop = new AbortController();
		const res = await pl.fetchRaw("/live/changes", stop.signal, { accept: "text/event-stream" });
		let stream = "";
		const reading = (async () => {
			const decoder = new TextDecoder();
			for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) stream += decoder.decode(chunk, { stream: true });
		})().catch(() => undefined);
		/** Which of the two topics arrive in the 2 s after `act`. */
		const after = async (act: () => Promise<unknown>) => {
			const from = stream.length;
			await act();
			await pause(2_000);
			const heard = [...stream.slice(from).matchAll(/"topics":\[([^\]]*)\]/g)].flatMap((m) => JSON.parse(`[${m[1]}]`) as string[]);
			return unique(heard.filter((t) => t === "attention" || t === "threads"));
		};
		try {
			await pause(500);
			const counted = await count("delete", { ids: [gone] });
			expect(await after(() => apply(counted.batchId))).toEqual(["attention", "threads"]);
			expect(await after(() => undo(counted.batchId))).toEqual(["attention", "threads"]);
		} finally {
			stop.abort();
			await reading;
		}
	});

	it("is not a message search hit and is not counted in its total", async () => {
		const [gone, kept] = await pair();
		for (const threadId of [gone, kept])
			await (await db()).threadEvent.create({
				data: { threadId, seq: 0, branchId: "run", event: JSON.stringify({ kind: "agent_step", text: "The zebrafish pool drained." }) },
			});
		const search = async () => {
			const found = await pl.api<SearchMessages>("/threads/search-messages?q=zebrafish");
			return { hits: unique(found.hits.map((h) => h.threadId)), total: found.total };
		};
		expect(await search()).toEqual({ hits: sorted(gone, kept), total: 2 });

		await remove(gone);

		expect(await search()).toEqual({ hits: [kept], total: 1 });
	});

	it.each([
		["a query", "lists-mark"],
		["an empty query", ""],
	])("is not offered by the @ picker for %s", async (_name, q) => {
		const [gone, kept] = await pair();
		const offered = async () =>
			unique(
				(await pl.api<{ hits: { ref?: { kind: string; id: string } }[] }>(`/references/search?trigger=%40&limit=50&q=${q}`)).hits
					.flatMap((h) => (h.ref?.kind === "thread" ? [h.ref.id] : [])),
			);
		expect(await offered()).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await offered()).toEqual([kept]);
	});

	const toolIds = async (runId: string, args: Record<string, unknown>) => {
		const tool = (await pl.gateway()).tools.find((t) => t.name === "pl_thread_list");
		if (!tool) throw new Error("no tool pl_thread_list");
		const out = await executeTool(tool, args, { runId, signal: new AbortController().signal });
		// The answer names each thread by the first eight characters of its id.
		const short = [...out.output.matchAll(/^- ([0-9a-f]{8}) "/gm)].map((m) => m[1] as string);
		const rows = await (await pl.prisma()).thread.findMany({ select: { id: true } });
		return unique(short.map((s) => rows.filter((r) => r.id.startsWith(s))).flatMap((r) => (r.length === 1 && r[0] ? [r[0].id] : [])));
	};

	const newProject = async () =>
		(await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: pl.localRepo(randomUUID().slice(0, 8)) } })).id;

	it("is not in the agent's list of its project's threads", async () => {
		const repositoryId = await newProject();
		const [gone, kept] = await pair({ repositoryId });
		const caller = (await thread({ repositoryId, status: "running" })).id;
		expect(await toolIds(caller, {})).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await toolIds(caller, {})).toEqual([kept]);
	});

	it("is not in the agent's list of the threads it started", async () => {
		const starter = await thread({ status: "running" });
		const [gone, kept] = await pair({ parentId: starter.id, rootId: starter.id, depth: 1 });
		expect(await toolIds(starter.id, { startedBy: "me" })).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await toolIds(starter.id, { startedBy: "me" })).toEqual([kept]);
	});

	it("is not listed by GET /threads for its project", async () => {
		const id = await newProject();
		const [gone, kept] = await pair({ repositoryId: id });
		const listed = async () => unique((await pl.api<{ data: { id: string }[] }>(`/threads?repositoryId=${id}`)).data.map((t) => t.id));
		expect(await listed()).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await listed()).toEqual([kept]);
	});

	it("is not among the threads its starter's details card links", async () => {
		const starter = await thread();
		const [gone, kept] = await pair({ parentId: starter.id, rootId: starter.id, depth: 1 });
		const linked = async () => {
			const links = await pl.api<ThreadLinks>(`/threads/${starter.id}/links`);
			return unique(links.started.map((l) => l.id));
		};
		expect(await linked()).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await linked()).toEqual([kept]);
	});

	it("leaves the notifications a window is told are active", async () => {
		const [gone, kept] = await pair();
		const events = new Map([[await unreadEvent(gone), gone], [await unreadEvent(kept), kept]]);
		const active = async () => {
			const out = await pl.api<{ active: string[] }>("/attention/delivery", {
				method: "POST",
				body: { id: "lists-window", shell: false, focused: false, viewing: null },
			});
			return unique(out.active.flatMap((e) => events.get(e) ?? []));
		};
		expect(await active()).toEqual(sorted(gone, kept));

		await remove(gone);

		expect(await active()).toEqual([kept]);
	});
});

describe("what a count says about messages still waiting", () => {
	/** Stored messages of a thread's line, each in a state; `editId` is an edit left open. */
	async function line(threadId: string, ...items: { state?: string; editId?: string }[]) {
		const prisma = await db();
		for (const item of items)
			await prisma.queueItem.create({
				data: { id: randomUUID(), threadId: threadId, senderKind: "person", text: "and the logs", ...item },
			});
	}
	const gone = [{ state: "handed_over" }, { state: "read" }, { state: "taken_back" }];
	const open = () => ({ editId: randomUUID() });
	const counts = async (action: string, ids: string[]) => {
		const c = (await count(action, { ids })) as unknown as { waiting: number; editing: number };
		return [c.waiting, c.editing];
	};

	/** Two threads and a side question of the first: 4 waiting, 2 of them being edited. */
	async function lined() {
		const [a, b] = [await thread(), await thread()];
		const side = await thread({ parentId: a.id, role: "side question" });
		await line(a.id, {}, open(), ...gone);
		await line(b.id, {});
		await line(side.id, open(), ...gone);
		return { ids: [a.id, b.id], a };
	}

	it.each(["off", "on"])("adds up, for a delete, the waiting messages of its threads and their side questions, and the edits left open, with the message queue %s", async (queue) => {
		await pl.api("/previews/message-queue", { method: "PUT", body: { on: queue === "on" } });
		const { ids } = await lined();

		expect(await counts("delete", ids)).toEqual([4, 2]);
	});

	it("counts no message that is handed over, read or taken back, not even with an edit id left on it", async () => {
		const t = await thread();
		await line(t.id, ...gone.map((g) => ({ ...g, ...open() })));

		expect(await counts("delete", [t.id])).toEqual([0, 0]);
	});

	it.each(["stop", "settle", "archive"])("says 0 and 0 for %s", async (action) => {
		const { ids } = await lined();

		expect(await counts(action, ids)).toEqual([0, 0]);
	});
});

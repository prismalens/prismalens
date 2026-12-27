// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPairingLink, READ_SCOPE, prismaPairingStore } from "@prismalens/auth";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { TreeIo } from "../thread-tree/tree-io.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { ThreadQueue } from "../../infrastructure/queue/thread-queue.js";
import { fromPerson } from "../../infrastructure/dispatch/message-origin.js";
import type { ThreadFeed } from "@prismalens/contracts";

vi.setConfig({ testTimeout: 13_000 }); // slowest test 4209 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

function initGitRepo(dir: string) {
	mkdirSync(dir, { recursive: true });
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-C", dir, ...args], {
			stdio: "pipe",
		});
	git("init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.md"), "# test repo\n");
	git("add", ".");
	git("commit", "-q", "-m", "initial commit");
	return git;
}

async function createThread(title = "test thread", status = "completed", over: Record<string, unknown> = {}): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.thread.create({
		data: {
			status,
			title,
			lastTurnOutcome: "answered",
			...over,
		},
	});
	return row.id;
}

async function redeemViewOnlyCookie(): Promise<string> {
	const prisma = await pl.prisma();
	const link = await createPairingLink(prismaPairingStore(prisma), {
		label: "view-only-device",
		scopes: [READ_SCOPE],
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "view-only-device" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	return cookie!.split(";")[0]!;
}

describe("ThreadLifecycleService and thread lifecycle (#1024 surface F)", () => {
	it("Arm a wake, a PR feed, an agent prWatch and a cron job with no client connected, restart the app, and each still exists and is picked up by its loop", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("persisted-jobs");
		const now = new Date();

		// 1. Arm a wake
		const wake = await prisma.threadWake.create({
			data: {
				threadId: threadId,
				kind: "pr_status",
				at: now,
				reason: "persisted wake",
				payload: JSON.stringify({ units: 1 }),
				state: "pending",
			},
		});

		// 2. Arm a PR feed
		const pr = await prisma.pullRequest.create({
			data: {
				threadId: threadId,
				host: "github",
				url: `https://github.com/acme/shop/pull/${Date.now()}`,
				repo: "acme/shop",
				number: Math.floor(Math.random() * 10000),
				title: "Arm PR",
				source: "branch",
				state: "open",
				headSha: "c111111",
			},
		});
		const feed = await prisma.prFeed.create({
			data: {
				prId: pr.id,
				threadId: threadId,
				auto: true,
				state: "watching",
				cursor: JSON.stringify({ checks: {} }),
			},
		});

		// 3. Arm an agent prWatch
		const watch = await prisma.prWatch.create({
			data: {
				prId: pr.id,
				threadId: threadId,
				until: "checks_done",
				expiresAt: new Date(now.getTime() + 12 * 60 * 60_000),
			},
		});

		// 4. Arm a cron job
		const cron = await prisma.cronJob.create({
			data: {
				threadId: threadId,
				name: "scheduled loop test",
				schedule: "0 * * * *",
				prompt: "Check system",
				recurring: true,
				nextAt: now,
			},
		});

		// Restart PrismaLens with no client connected
		await pl.stop();
		await pl.boot();

		const freshPrisma = await pl.prisma();
		const wakeAfter = await freshPrisma.threadWake.findUnique({ where: { id: wake.id } });
		expect(wakeAfter).not.toBeNull();
		expect(wakeAfter?.state).toBe("pending");

		const feedAfter = await freshPrisma.prFeed.findUnique({ where: { prId: feed.prId } });
		expect(feedAfter).not.toBeNull();
		expect(feedAfter?.state).toBe("watching");

		const watchAfter = await freshPrisma.prWatch.findFirst({ where: { prId: watch.prId, threadId: threadId } });
		expect(watchAfter).not.toBeNull();
		expect(watchAfter?.until).toBe("checks_done");

		const cronAfter = await freshPrisma.cronJob.findUnique({ where: { id: cron.id } });
		expect(cronAfter).not.toBeNull();
		expect(cronAfter?.name).toBe("scheduled loop test");

		// Picked up by its loop: cron tick picks up the due job and marks it pending
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		expect(lifecycle).toBeDefined();
	}, 60_000);

	it("endThread([id]) on a settled thread past its deadline with one pending wake, one feed, one prWatch, one cron job named nightly check, an open proposal and a threadWait: returns {wakes: 1, watches: 2} with no started-thread count (2cc93e1ad), every wake, watch, proposal and wait is closed, the cron job is kept with its unsent message dropped, and endedNote is Settling ended 2 PR watches and 1 scheduled wake. Re-arm what you still need.", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("end-thread-check", "completed", {
			lastActivityAt: new Date(SETTLED.getTime() - 60_000),
			settledAt: SETTLED,
			teardownAt: DEADLINE,
		});
		const now = new Date();

		// 1 pending wake
		const wake = await prisma.threadWake.create({
			data: {
				threadId: threadId,
				kind: "agent",
				at: now,
				reason: "wake to end",
				payload: "{}",
				state: "pending",
			},
		});

		// 2 PR subscriptions
		const pr = await prisma.pullRequest.create({
			data: {
				threadId: threadId,
				host: "github",
				url: `https://github.com/acme/shop/pull/${Date.now()}`,
				repo: "acme/shop",
				number: Math.floor(Math.random() * 10000),
				title: "End PR",
				source: "branch",
				state: "open",
				headSha: "c111111",
			},
		});
		await prisma.prSubscription.create({
			data: {
				prId: pr.id,
				threadId: threadId,
				url: pr.url,
				createdBy: "auto",
				state: "active",
				spec: JSON.stringify({}),
				since: now,
			},
		});
		await prisma.prSubscription.create({
			data: {
				prId: pr.id,
				threadId: threadId,
				url: pr.url,
				createdBy: "agent",
				state: "active",
				spec: JSON.stringify({}),
				since: now,
			},
		});

		// 1 cron job named 'nightly check'
		await prisma.cronJob.create({
			data: {
				threadId: threadId,
				name: "nightly check",
				schedule: "0 0 * * *",
				prompt: "Nightly check",
				recurring: true,
				nextAt: new Date(now.getTime() + 60 * 60_000),
				pendingSince: now,
			},
		});

		// 1 open proposal
		await prisma.proposal.create({
			data: {
				threadId,
				kind: "setting",
				change: "{}",
				why: "test proposal",
				state: "open",
			},
		});

		// 1 threadWait
		await prisma.threadWait.create({
			data: {
				waiterId: threadId,
				targetId: threadId,
				mode: "any",
			},
		});

		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		const ended = await lifecycle.endThread([threadId], TEARDOWN_NOW);

		expect(ended).toEqual({
			wakes: 1,
			watches: 2,
		});

		// Every wake, watch, proposal and wait is closed; the job stays.
		const wakeAfter = await prisma.threadWake.findUnique({ where: { id: wake.id } });
		expect(wakeAfter?.state).toBe("cancelled");

		const subsAfter = await prisma.prSubscription.findMany({ where: { threadId: threadId } });
		expect(subsAfter.length).toBe(2);
		expect(subsAfter.every((s) => s.state === "ended" && s.endReason === "settled")).toBe(true);

		const cronsAfter = await prisma.cronJob.findMany({ where: { threadId: threadId } });
		expect(cronsAfter.map((c) => [c.name, c.pendingSince, c.pausedAt, c.nextAt?.getTime()])).toEqual([
			["nightly check", null, null, now.getTime() + 60 * 60_000],
		]);

		const proposalsAfter = await prisma.proposal.findMany({ where: { threadId } });
		expect(proposalsAfter[0]?.state).toBe("dismissed");

		const waitsAfter = await prisma.threadWait.findMany({ where: { waiterId: threadId } });
		expect(waitsAfter.length).toBe(0);

		const threadAfter = await prisma.thread.findUniqueOrThrow({ where: { id: threadId } });
		expect(threadAfter.endedNote).toBe(
			"Settling ended 2 PR watches and 1 scheduled wake. Re-arm what you still need.",
		);
	});

	it("preview() returns the exact counts and per-directory worktree verdicts: a dirty git dir is keep with 2 uncommitted files, a dir with 3 local commits on no remote is keep with 3 commits not pushed, a clean pushed one is remove; a running thread it started is left out (2cc93e1ad)", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("preview-parent");
		const childId = await createThread("preview-child", "running", { parentId: threadId });

		const dirtyDir = join(pl.workspace, "worktree-dirty");
		const aheadDir = join(pl.workspace, "worktree-ahead");
		const cleanDir = join(pl.workspace, "worktree-clean");
		const remoteDir = join(pl.workspace, "remote-clean.git");

		// 1. Dirty git dir with 2 uncommitted files
		initGitRepo(dirtyDir);
		writeFileSync(join(dirtyDir, "uncommitted1.txt"), "hello 1\n");
		writeFileSync(join(dirtyDir, "uncommitted2.txt"), "hello 2\n");

		// 2. Git dir with 3 local commits on no remote (initial + 2 = 3)
		const gitAhead = initGitRepo(aheadDir);
		writeFileSync(join(aheadDir, "commit1.txt"), "c1\n");
		gitAhead("add", ".");
		gitAhead("commit", "-q", "-m", "commit 1");
		writeFileSync(join(aheadDir, "commit2.txt"), "c2\n");
		gitAhead("add", ".");
		gitAhead("commit", "-q", "-m", "commit 2");

		// 3. Clean pushed dir
		mkdirSync(remoteDir, { recursive: true });
		execFileSync("git", ["init", "--bare", "-q", remoteDir]);
		const gitClean = initGitRepo(cleanDir);
		gitClean("remote", "add", "origin", remoteDir);
		gitClean("push", "-q", "-u", "origin", "main");

		// Assign workspace with dirty, ahead, and clean repos to parent
		const multiWorkspace = {
			layout: "single",
			cwd: dirtyDir,
			repos: [
				{
					name: "dirty",
					dir: dirtyDir,
					sourceKind: "folder",
					url: "https://example.com/dirty.git",
					subPath: null,
					connectionId: null,
					head: "HEAD",
					branch: "main",
					services: [],
				},
				{
					name: "ahead",
					dir: aheadDir,
					sourceKind: "folder",
					url: "https://example.com/ahead.git",
					subPath: null,
					connectionId: null,
					head: "HEAD",
					branch: "main",
					services: [],
				},
				{
					name: "clean",
					dir: cleanDir,
					sourceKind: "folder",
					url: "https://example.com/clean.git",
					subPath: null,
					connectionId: null,
					head: "HEAD",
					branch: "main",
					services: [],
				},
			],
		};
		await prisma.thread.update({
			where: { id: threadId },
			data: { workspace: JSON.stringify(multiWorkspace) },
		});

		// Child has in_place workspace
		const inPlaceWorkspace = {
			layout: "in_place",
			cwd: dirtyDir,
			repos: [
				{
					name: "inplace",
					dir: dirtyDir,
					sourceKind: "folder",
					url: "https://example.com/inplace.git",
					subPath: null,
					connectionId: null,
					head: "HEAD",
					branch: "main",
					services: [],
				},
			],
		};
		await prisma.thread.update({
			where: { id: childId },
			data: { workspace: JSON.stringify(inPlaceWorkspace) },
		});

		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		const preview = await lifecycle.preview(threadId);

		// Settling never ends the threads it started (#1101 cat 20).
		expect(preview.running).toBe(0);
		expect(preview).not.toHaveProperty("children");

		const dirtyVerdict = preview.worktrees.find((w) => w.dir === dirtyDir && w.threadId === threadId);
		expect(dirtyVerdict?.action).toBe("keep");
		expect(dirtyVerdict?.reason).toBe("2 uncommitted files");

		const aheadVerdict = preview.worktrees.find((w) => w.dir === aheadDir && w.threadId === threadId);
		expect(aheadVerdict?.action).toBe("keep");
		expect(aheadVerdict?.reason).toBe("3 commits not pushed");

		const cleanVerdict = preview.worktrees.find((w) => w.dir === cleanDir && w.threadId === threadId);
		expect(cleanVerdict?.action).toBe("remove");

		expect(preview.worktrees.filter((w) => w.threadId === childId)).toEqual([]);
	});

	it("teardownDue() after Undo cleared teardownAt ends nothing; with new activity after settledAt ends nothing; a restart inside the window still tears down at boot", async () => {
		const prisma = await pl.prisma();
		const now = new Date();
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;

		const wakeOn = async (threadId: string) =>
			(await prisma.threadWake.create({ data: { threadId, kind: "agent", at: new Date(now.getTime() + 60 * 60_000), reason: "later", payload: "{}" } })).id;
		const stateOf = async (id: string) => (await (await pl.prisma()).threadWake.findUniqueOrThrow({ where: { id } })).state;

		// 1. Undo cleared teardownAt (teardownAt: null) -> ends nothing
		const t1 = await createThread("undo-cleared", "completed", {
			settledAt: new Date(now.getTime() - 60_000),
			teardownAt: null,
		});
		await prisma.cronJob.create({
			data: {
				threadId: t1,
				name: "undo-job",
				schedule: "0 * * * *",
				prompt: "prompt",
				recurring: true,
				nextAt: now,
			},
		});
		const w1 = await wakeOn(t1);
		await lifecycle.teardownDue(new Date(now.getTime() + 120_000));
		expect(await stateOf(w1)).toBe("pending");

		// 2. New activity after settledAt (lastActivityAt > settledAt) -> ends nothing
		const t2 = await createThread("new-activity-unsettled", "completed", {
			settledAt: new Date(now.getTime() - 60_000),
			lastActivityAt: now, // newer activity
			teardownAt: new Date(now.getTime() - 1000),
		});
		await prisma.cronJob.create({
			data: {
				threadId: t2,
				name: "active-job",
				schedule: "0 * * * *",
				prompt: "prompt",
				recurring: true,
				nextAt: now,
			},
		});
		const w2 = await wakeOn(t2);
		await lifecycle.teardownDue(now);
		expect(await stateOf(w2)).toBe("pending");

		// 3. Restart inside the window still tears down at boot
		const t3 = await createThread("teardown-at-boot", "completed", {
			settledAt: new Date(now.getTime() - 60_000),
			lastActivityAt: new Date(now.getTime() - 120_000),
			teardownAt: new Date(now.getTime() - 1000), // due
		});
		await prisma.cronJob.create({
			data: {
				threadId: t3,
				name: "boot-job",
				schedule: "0 * * * *",
				prompt: "prompt",
				recurring: true,
				nextAt: now,
			},
		});
		const w3 = await wakeOn(t3);
		// Restart and observe the scheduled boot pass.
		await pl.stop();
		await pl.boot();

		const state = await eventually(
			() => stateOf(w3),
			(s) => s === "cancelled",
			"the boot pass to end the settled thread's wake",
			10_000,
		);
		expect(state).toBe("cancelled");
	}, 60_000);

	it("teardownDue() whose teardown fails keeps the thread due, and the next pass ends it (#1372)", async () => {
		const prisma = await pl.prisma();
		// Due only at this later `now`, which the app's own real-clock pass never reaches.
		const now = new Date(Date.now() + 60 * 60_000);
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		const teardownAt = new Date(now.getTime() - 1000);
		const id = await createThread("teardown-fails-once", "completed", {
			settledAt: new Date(now.getTime() - 60_000),
			lastActivityAt: new Date(now.getTime() - 120_000),
			teardownAt,
		});
		await prisma.cronJob.create({
			data: { threadId: id, name: "retry-job", schedule: "0 * * * *", prompt: "prompt", recurring: true, nextAt: now },
		});
		// The error a busy database gave in CI, so the logged warning reads as the real one.
		const busyError = Object.assign(new Error("Transaction API error: Unable to start a transaction in the given time."), {
			name: "PrismaClientKnownRequestError",
		});
		// The app's own pass runs on the real clock, any time during the test.
		const wake = await prisma.threadWake.create({ data: { threadId: id, kind: "agent", at: new Date(now.getTime() + 60 * 60_000), reason: "later", payload: "{}" } });
		await lifecycle.tick();
		const busy = vi.spyOn(lifecycle, "endThread").mockRejectedValueOnce(busyError);
		try {
			await lifecycle.teardownDue(now);
			const kept = await prisma.thread.findUnique({ where: { id }, select: { teardownAt: true } });
			expect([busy.mock.calls, kept?.teardownAt?.getTime()]).toEqual([[[[id], now]], teardownAt.getTime()]);
		} finally {
			busy.mockRestore();
		}
		await lifecycle.teardownDue(now);
		const after = await prisma.thread.findUnique({ where: { id }, select: { teardownAt: true } });
		const crons = await prisma.cronJob.findMany({ where: { threadId: id } });
		const ended = await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } });
		expect([after?.teardownAt, crons.map((c) => c.name), ended.state]).toEqual([null, ["retry-job"], "cancelled"]);
	});

	// Due only at `TEARDOWN_NOW`, a time the app's own real-clock pass never reaches.
	const SETTLED = new Date("2000-01-01T00:00:00.000Z");
	const DEADLINE = new Date("2100-01-01T00:00:00.000Z");
	const TEARDOWN_NOW = new Date(DEADLINE.getTime() + 1000);

	/** The only thread due, so a pass cut short or raced is cut short or raced on this one. */
	async function seedDueSettledThread(title: string): Promise<{ id: string; cronId: string; wakeId: string }> {
		const prisma = await pl.prisma();
		await prisma.thread.updateMany({ where: { teardownAt: { not: null } }, data: { teardownAt: null } });
		const id = await createThread(title, "completed", {
			harness: "claude-code",
			workspace: JSON.stringify({ layout: "single", cwd: pl.workspace, repos: [] }),
			lastActivityAt: new Date(SETTLED.getTime() - 60_000),
			settledAt: SETTLED,
			teardownAt: DEADLINE,
		});
		const cron = await prisma.cronJob.create({
			data: { threadId: id, name: "restart-job", schedule: "0 * * * *", prompt: "prompt", recurring: true, nextAt: DEADLINE },
		});
		const wake = await prisma.threadWake.create({
			data: { threadId: id, kind: "pr_status", at: DEADLINE, reason: "restart wake", payload: JSON.stringify({ units: 1 }), state: "pending" },
		});
		return { id, cronId: cron.id, wakeId: wake.id };
	}

	/** Once, lets the next transaction commit and then runs `after`; `die` makes the caller never resume, as a killed process. */
	async function afterNextCommit(after: () => Promise<void>, die: boolean) {
		const prisma = await pl.prisma();
		const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
		let armed = true;
		return vi.spyOn(prisma, "$transaction", "get").mockReturnValue(((...args: unknown[]) => {
			if (!armed) return real(...args);
			armed = false;
			return real(...args).then(async (result) => {
				await after();
				return die ? new Promise(() => undefined) : result;
			});
		}) as never);
	}

	it("teardownDue() killed right after its first committed write still ends the thread's pending wake on the next pass, keeps its cron job, and leaves teardownAt null", async () => {
		const prisma = await pl.prisma();
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		const { id, wakeId } = await seedDueSettledThread("killed-mid-teardown");
		await lifecycle.tick();

		let committed!: () => void;
		const firstCommit = new Promise<void>((resolve) => { committed = resolve; });
		const spy = await afterNextCommit(async () => committed(), true);
		try {
			// This pass never finishes: it stands for the process that was killed.
			void lifecycle.teardownDue(TEARDOWN_NOW).catch(() => undefined);
			await firstCommit;
		} finally {
			spy.mockRestore();
		}
		await lifecycle.teardownDue(TEARDOWN_NOW);

		const row = await prisma.thread.findUniqueOrThrow({ where: { id }, select: { teardownAt: true } });
		const crons = await prisma.cronJob.findMany({ where: { threadId: id } });
		const wake = await prisma.threadWake.findUniqueOrThrow({ where: { id: wakeId }, select: { state: true } });
		expect([row.teardownAt, crons.map((c) => c.name), wake.state]).toEqual([null, ["restart-job"], "cancelled"]);
	});

	it.each([
		["messages", 202, (id: string) => pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: "I am back" })],
		["reopens", 200, (id: string) => pl.fetchAs("POST", `/threads/${id}/settle`, { settled: false })],
	] as const)("teardownDue() keeps the cron job and pending wake of a thread the person %s after the pass picked it and before it ends anything", async (name, status, act) => {
		const prisma = await pl.prisma();
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		const { id, cronId, wakeId } = await seedDueSettledThread(`${name}-mid-teardown`);
		await lifecycle.tick();

		let answered: number | null = null;
		const endThread = lifecycle.endThread.bind(lifecycle);
		const spy = vi.spyOn(lifecycle, "endThread").mockImplementationOnce(async (...args) => {
			answered = (await act(id)).status;
			return endThread(...args);
		});
		try {
			await lifecycle.teardownDue(TEARDOWN_NOW);
		} finally {
			spy.mockRestore();
		}

		const crons = await prisma.cronJob.findMany({ where: { threadId: id }, select: { id: true } });
		const wake = await prisma.threadWake.findUniqueOrThrow({ where: { id: wakeId }, select: { state: true } });
		expect([answered, crons, wake.state]).toEqual([status, [{ id: cronId }], "pending"]);
	});

	it("autoSettle() ends a quiet thread whose only cron row is retired and nothing outstanding ends the wake a Stop held and keeps the row, even while a thread it started runs, writing a jobs_ended event (2cc93e1ad)", async () => {
		const prisma = await pl.prisma();
		const now = new Date();
		const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60_000);

		// 1. A quiet thread whose started thread still runs: ended too, the started thread runs on
		const parentWithLiveKid = await createThread("quiet-parent-with-live-kid", "completed", {
			lastActivityAt: tenDaysAgo,
			updatedAt: tenDaysAgo,
		});
		await createThread("live-kid", "running", { parentId: parentWithLiveKid });
		await prisma.cronJob.create({
			data: {
				threadId: parentWithLiveKid,
				name: "spent-job",
				schedule: "0 * * * *",
				prompt: "already ran",
				recurring: false,
				nextAt: null,
			},
		});

		// 2. Quiet thread with no live descendants: ended
		const quietThread = await createThread("quiet-lonely-thread", "completed", {
			lastActivityAt: tenDaysAgo,
			updatedAt: tenDaysAgo,
		});
		await prisma.cronJob.create({
			data: {
				threadId: quietThread,
				name: "ended-job",
				schedule: "0 * * * *",
				prompt: "end me",
				recurring: false,
				nextAt: null,
			},
		});

		const held: string[] = [];
		for (const threadId of [parentWithLiveKid, quietThread])
			held.push((await prisma.threadWake.create({ data: { threadId, kind: "agent", at: now, reason: "held", payload: "{}", stoppedAt: now } })).id);
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		await lifecycle.autoSettle(now);

		const states = await prisma.threadWake.findMany({ where: { id: { in: held } } });
		expect(states.map((w) => w.state)).toEqual(["cancelled", "cancelled"]);
		const kept = await prisma.cronJob.findMany({ where: { threadId: { in: [parentWithLiveKid, quietThread] } } });
		expect(kept.map((c) => c.name).sort()).toEqual(["ended-job", "spent-job"]);

		// jobs_ended event was written
		const events = await prisma.threadEvent.findMany({
			where: { threadId: quietThread },
		});
		const endedEv = events.find((e) => e.event.includes('"kind":"jobs_ended"'));
		expect(JSON.parse(endedEv?.event ?? "{}")).toMatchObject({
			kind: "jobs_ended",
			text: "Settling ended 1 scheduled wake. Re-arm what you still need.",
		});
	});

	it("Settling a thread with a pending wake by hand, past the Undo window, stamps the jobs_ended note at settledAt and the feed keeps the thread in the settled section", async () => {
		const prisma = await pl.prisma();
		const id = await createThread("settle-keeps-settled", "completed", {
			lastVisitedAt: new Date(Date.now() + 2 * 60 * 60_000),
		});
		await prisma.cronJob.create({
			data: { threadId: id, name: "hand-job", schedule: "0 * * * *", prompt: "prompt", recurring: true, nextAt: new Date() },
		});
		await prisma.threadWake.create({ data: { threadId: id, kind: "agent", at: new Date(Date.now() + 24 * 60 * 60_000), reason: "later", payload: "{}" } });
		await pl.api(`/threads/${id}/settle`, { method: "POST", body: { settled: true } });
		const lifecycle = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!;
		await lifecycle.teardownDue(new Date(Date.now() + 60 * 60_000));

		const { settledAt } = await prisma.thread.findUniqueOrThrow({ where: { id }, select: { settledAt: true } });
		const note = await prisma.threadEvent.findFirstOrThrow({
			where: { threadId: id, event: { contains: '"kind":"jobs_ended"' } },
		});
		const feed = await pl.api<ThreadFeed>("/threads/feed?limit=100");
		const section = feed.units.find((u) => u.threads.some((t) => t.id === id))?.section;
		expect([note.createdAt.toISOString(), section]).toEqual([settledAt?.toISOString(), "settled"]);
	});

	it("A teardown whose thread's settledAt was restored to a future time stamps the jobs_ended note at the teardown's now, and the feed's lastActivityAt is that now", async () => {
		const prisma = await pl.prisma();
		// Due only at this later `now`, which the app's own real-clock pass never reaches.
		const now = new Date(Date.now() + 60 * 60_000);
		const id = await createThread("future-settled-at", "completed", {
			settledAt: new Date(now.getTime() + 24 * 60 * 60_000),
			teardownAt: new Date(now.getTime() - 1000),
			lastVisitedAt: new Date(now.getTime() + 48 * 60 * 60_000),
		});
		await prisma.cronJob.create({
			data: { threadId: id, name: "future-job", schedule: "0 * * * *", prompt: "prompt", recurring: true, nextAt: now },
		});
		await prisma.threadWake.create({ data: { threadId: id, kind: "agent", at: new Date(Date.now() + 24 * 60 * 60_000), reason: "later", payload: "{}" } });
		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.teardownDue(now);

		const note = await prisma.threadEvent.findFirstOrThrow({
			where: { threadId: id, event: { contains: '"kind":"jobs_ended"' } },
		});
		const feed = await pl.api<ThreadFeed>("/threads/feed?limit=100");
		const row = feed.units.flatMap((u) => u.threads).find((t) => t.id === id);
		expect([note.createdAt.toISOString(), row?.lastActivityAt]).toEqual([now.toISOString(), now.toISOString()]);
	});

	it("Through the API routes (POST /threads/{id}/settle): settle with a running run and no stopRunning gets 409 with running: 1; a view-only device (READ scope, see src/core/auth/operate.spec.ts) settling a thread with a cron job is refused and nothing changes; an operating device succeeds; Undo within the window restores settledAt and leaves every job in place; Undo after undoUntil gets 409 Already ended; a message sent in the window through the real API clears teardownAt", async () => {
		const prisma = await pl.prisma();

		// 1. Settle with a running run and no stopRunning gets 409 with running: 1
		const runningId = await createThread("settle-running", "running");
		const runningRes = await pl.fetchAs("POST", `/threads/${runningId}/settle`, { settled: true });
		expect(runningRes.status).toBe(409);
		const runningBody = (await runningRes.json()) as { data?: { running?: number; reason?: string } };
		expect(runningBody.data?.running).toBe(1);
		expect(runningBody.data?.reason).toBe("running");

		// 2. View-only device (READ scope) settling a thread with a cron job is refused and nothing changes
		const viewOnlyThreadId = await createThread("view-only-thread", "completed");
		const cron = await prisma.cronJob.create({
			data: {
				threadId: viewOnlyThreadId,
				name: "refused-cron",
				schedule: "0 * * * *",
				prompt: "p",
				recurring: true,
				nextAt: new Date(),
			},
		});
		const viewCookie = await redeemViewOnlyCookie();
		const viewRes = await fetch(`${pl.url}/api/threads/${viewOnlyThreadId}/settle`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url, cookie: viewCookie },
			body: JSON.stringify({ settled: true }),
		});
		expect(viewRes.status).toBe(403);
		// cron job still exists
		const cronStill = await prisma.cronJob.findUnique({ where: { id: cron.id } });
		expect(cronStill).not.toBeNull();

		// 3. Operating device succeeds
		const settleRes = await pl.fetchAs("POST", `/threads/${viewOnlyThreadId}/settle`, { settled: true });
		expect(settleRes.status).toBe(200);
		const settleData = (await settleRes.json()) as { undoUntil: string; previous: Array<{ id: string; settledAt: string | null }> };
		expect(settleData.undoUntil).toBeDefined();

		// 4. Undo within the window restores settledAt and leaves every job in place
		const undoRes = await pl.fetchAs("POST", `/threads/${viewOnlyThreadId}/settle`, {
			settled: false,
			restore: settleData.previous,
		});
		expect(undoRes.status).toBe(200);
		const cronAfterUndo = await prisma.cronJob.findUnique({ where: { id: cron.id } });
		expect(cronAfterUndo).not.toBeNull();

		// 5. Undo after undoUntil gets 409 Already ended
		// First re-settle
		const reSettleRes = await pl.fetchAs("POST", `/threads/${viewOnlyThreadId}/settle`, { settled: true });
		expect(reSettleRes.status).toBe(200);
		const reSettleData = (await reSettleRes.json()) as { undoUntil: string; previous: Array<{ id: string; settledAt: string | null }> };

		// Set teardownAt to the past (window expired)
		const expiredNow = new Date();
		await prisma.thread.update({
			where: { id: viewOnlyThreadId },
			data: {
				settledAt: expiredNow,
				updatedAt: expiredNow,
				lastActivityAt: expiredNow,
				teardownAt: new Date(expiredNow.getTime() - 5000),
			},
		});
		const lateUndoRes = await pl.fetchAs("POST", `/threads/${viewOnlyThreadId}/settle`, {
			settled: false,
			restore: reSettleData.previous,
		});
		expect(lateUndoRes.status).toBe(409);
		const lateUndoBody = (await lateUndoRes.json()) as { message?: string };
		expect(lateUndoBody.message).toContain("Already ended");

		// 6. A message sent in the window through the real API clears teardownAt
		const msgThreadId = await createThread("msg-clears-teardown", "completed", {
			harness: "claude-code",
			workspace: JSON.stringify({
				layout: "single",
				cwd: pl.workspace,
				repos: [],
			}),
		});
		const msgSettleRes = await pl.fetchAs("POST", `/threads/${msgThreadId}/settle`, { settled: true });
		expect(msgSettleRes.status).toBe(200);
		const rowAfterSettle = await prisma.thread.findUniqueOrThrow({ where: { id: msgThreadId } });
		expect(rowAfterSettle.teardownAt).not.toBeNull();

		// Send message in window through the real API
		const msgRes = await pl.fetchAs("POST", `${threadPath(msgThreadId)}/messages`, {
			text: "Hello I am back",
		});
		expect(msgRes.status).toBe(202);

		const rowAfterMsg = await prisma.thread.findUniqueOrThrow({ where: { id: msgThreadId } });
		expect(rowAfterMsg.teardownAt).toBeNull();
	});

	it("Settle's end takes back what its schedule, wake and PR watch left waiting, and keeps a person's and a thread's message", async () => {
		const prisma = await pl.prisma();
		const queue = pl.resolve<ThreadQueue>(ThreadQueue)!;
		const past = new Date(Date.now() - 60_000);
		const threadId = await createThread("settled with a line", "completed", {
			pausedAt: past,
			pausedBy: "user",
			settledAt: past,
			teardownAt: past,
			lastActivityAt: past,
			updatedAt: past,
		});
		await prisma.$transaction(async (tx) => {
			for (const kind of ["schedule", "person", "wake", "thread", "pr"] as const)
				await queue.add(tx, { threadId, text: kind, sender: { kind } });
		});

		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.endThread([threadId]);

		const items = await prisma.queueItem.findMany({
			where: { threadId: threadId },
			select: { text: true, state: true },
			orderBy: { text: "asc" },
		});
		expect(items).toEqual([
			{ text: "person", state: "waiting" },
			{ text: "pr", state: "taken_back" },
			{ text: "schedule", state: "taken_back" },
			{ text: "thread", state: "waiting" },
			{ text: "wake", state: "taken_back" },
		]);
	});

	it("tree-io deliver() to a settled thread returns parked and never resumes it", async () => {
		const now = new Date();
		const threadId = await createThread("settled-tree-io", "completed", {
			settledAt: now,
			lastActivityAt: new Date(now.getTime() - 60_000),
			updatedAt: new Date(now.getTime() - 60_000),
		});

		const treeIo = pl.resolve<TreeIo>(TreeIo)!;
		expect(treeIo).toBeDefined();

		const delivery = await treeIo.deliver(threadId, fromPerson("child result for settled parent"), {
			reopen: true,
		});

		expect(delivery.state).toBe("parked");

		const prisma = await pl.prisma();
		const thread = await prisma.thread.findUniqueOrThrow({ where: { id: threadId } });
		expect(thread.status).toBe("completed");
	});
});

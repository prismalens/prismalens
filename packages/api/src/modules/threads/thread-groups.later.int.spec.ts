// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type {
	LiveChange,
	SettleGroupResponse,
	SettleResponse,
	ThreadFeed,
	ThreadOrderResponse,
	UndoResponse,
	UnsettleGroupResponse,
} from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { clearReceipt, recordLeftovers, stampOf, writeReceipt } from "../../infrastructure/dispatch/harness-receipt.js";
import { runDirFor } from "../../infrastructure/dispatch/investigation-run.js";
import { AttentionService } from "../attention/attention.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000);
const SEEN = new Date("2099-01-01T00:00:00.000Z");
const STAMP = new Date("2025-06-01T00:00:00.000Z");

type Ids = Record<string, string>;

async function group(name: string): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position: 0 } })).id;
}

async function seed(groupId: string | null, rows: Array<[title: string, minute: number, place?: number, over?: Record<string, unknown>]>): Promise<Ids> {
	const prisma = await pl.prisma();
	const ids: Ids = {};
	for (const [title, minute, place, over] of rows) {
		const made = await prisma.investigation.create({
			data: {
				kind: "chat",
				status: "completed",
				title,
				lastTurnOutcome: "answered",
				autoSettle: "never",
				createdAt: at(minute),
				lastActivityAt: at(minute),
				lastVisitedAt: SEEN,
				updatedAt: STAMP,
				groupId,
				listPosition: place ?? null,
				...over,
			},
		});
		ids[title] = made.id;
	}
	return ids;
}

async function row(id: string) {
	const prisma = await pl.prisma();
	return prisma.investigation.findUniqueOrThrow({ where: { id } });
}

async function order(list: string): Promise<string[]> {
	const res = await pl.api<ThreadFeed>(`/threads/feed?groupId=${list}&limit=100`);
	return res.units.flatMap((u) => u.threads).map((t) => t.title ?? "");
}

const settleGroup = (id: string) => pl.api<SettleGroupResponse>(`/thread-groups/${id}/settle`, { method: "POST" });
const unsettleGroup = (settled: string) => pl.api<UnsettleGroupResponse>("/thread-groups/unsettle", { method: "POST", body: { settled } });
const settleOne = (id: string, settled: boolean) => pl.api<SettleResponse>(`/threads/${id}/settle`, { method: "POST", body: { settled } });
const sorted = (ids: string[]) => ids.slice().sort();

describe("Restore after a thread moved away", () => {
	it("Restore leaves the thread that moved to another group where it is and names its id as skipped, and the other thread returns to its earlier place", async () => {
		const doomed = await group("Doomed");
		const elsewhere = await group("Elsewhere");
		const t = await seed(doomed, [["Stays", 40, 1], ["Moves", 30, 2]]);

		const del = await pl.api<{ restore: string }>(`/thread-groups/${doomed}`, { method: "DELETE" });
		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [t.Moves], groupId: elsewhere } });
		const res = await pl.api<UndoResponse>("/thread-groups/restore", { method: "POST", body: { restore: del.restore } });

		expect(res).toEqual({ outcome: "undone", skipped: [t.Moves] });
		expect(await order(doomed)).toEqual(["Stays"]);
		expect(await order(elsewhere)).toEqual(["Moves"]);
		expect((await row(t.Stays)).listPosition).toBe(1);
	});
});

describe("A group settle and a later settle or reply", () => {
	const PR_URL = "https://github.com/cli/cli/pull/14927";
	const SHA = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
	const GH = "/repos/cli/cli";

	/** A host that answers a merge-ready pull request and accepts its merge. */
	const mergeHost = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
		if (url.pathname === `${GH}/pulls/14927/merge` && method === "PUT") return json({ merged: true });
		if (method !== "GET") return new Response("not found", { status: 404 });
		if (url.pathname === `${GH}/pulls/14927`)
			return json({
				html_url: PR_URL,
				number: 14927,
				title: "Add guided setup",
				state: "open",
				auto_merge: null,
				draft: false,
				merged: false,
				merged_at: null,
				mergeable: true,
				mergeable_state: "clean",
				user: { login: "octocat", avatar_url: null },
				head: { sha: SHA, ref: "setup", repo: { full_name: "cli/cli" } },
				base: { ref: "trunk", repo: { permissions: { push: true }, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true } },
				requested_reviewers: [],
				requested_teams: [],
			});
		if (url.pathname === "/user") return json({ login: "octocat" });
		if (url.pathname === `${GH}/pulls/14927/reviews`) return json([]);
		if (url.pathname === `${GH}/commits/${SHA}/check-runs`)
			return json({ total_count: 1, check_runs: [{ name: "test", status: "completed", conclusion: "success", app: { name: "CI", owner: { avatar_url: null } } }] });
		if (url.pathname === `${GH}/commits/${SHA}/status`) return json({ state: "success", total_count: 0, statuses: [] });
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	it("A thread settled by a merged pull request after the group settle is left as changed by the group's Undo and stays settled, and the group's other threads reopen", async () => {
		const prisma = await pl.prisma();
		const repo = await prisma.repository.create({
			data: { fullName: "cli/cli", url: "https://github.com/cli/cli.git", sourceKind: "url", metadata: JSON.stringify({ credentialConnectionId: "conn-1" }) },
		});
		const g = await group("Merged later");
		const t = await seed(g, [["Merged", 40, undefined, { repositoryId: repo.id }], ["Plain", 30]]);
		const link = await prisma.pullRequest.create({
			data: {
				investigationId: t.Merged,
				repositoryId: repo.id,
				host: "github",
				repo: "cli/cli",
				number: 14927,
				url: PR_URL,
				source: "agent",
				state: "open",
				headSha: SHA,
				detail: JSON.stringify({ account: "octocat", openedHere: true }),
			},
		});
		const credentials = {
			remoteCredential: vi.fn(async () => ({
				effectiveUrl: "https://github.com/cli/cli.git",
				authorization: (url: string, scheme: string) => (url.startsWith("https://github.com/") && scheme === "bearer" ? "Bearer tok-123" : undefined),
			})),
		};
		const investigations = {
			onEventsAppended: vi.fn(),
			lastEventSeq: vi.fn(async () => 41),
			appendEvents: vi.fn(async () => ({ inserted: 1, duplicates: 0 })),
		};
		const prs = new PullRequestsService(prisma as never, credentials as never, investigations as never, mergeHost);

		const settled = await settleGroup(g);
		expect(sorted(settled.ids)).toEqual(sorted(Object.values(t)));
		await settleOne(t.Merged, false);
		const merged = await prs.finish({
			id: t.Merged,
			prId: link.id,
			account: "octocat",
			headSha: SHA,
			baseRef: "trunk",
			method: "squash",
			action: "merge",
			confirmKey: randomUUID(),
		});
		expect(merged).toEqual({ state: "confirmed" });
		const mergedAt = (await row(t.Merged)).settledAt;
		expect(mergedAt).not.toBeNull();

		const undone = await unsettleGroup(settled.settled as string);

		expect(undone.ids).toEqual([t.Plain]);
		expect(undone.left).toEqual([{ id: t.Merged, reason: "changed" }]);
		expect((await row(t.Merged)).settledAt).toEqual(mergedAt);
		expect((await row(t.Plain)).settledAt).toBeNull();
	});

	it("A reply to a thread after the group settle reopens it: the group's Undo answers ended for it, writes nothing to it, and leaves its new run's result alone", async () => {
		const g = await group("Replied");
		const workspace = JSON.stringify({ layout: "single", cwd: pl.workspace, repos: [] });
		const t = await seed(g, [["Replied", 40, undefined, { harness: "claude-code", workspace }], ["Quiet", 30]]);

		const settled = await settleGroup(g);
		expect(sorted(settled.ids)).toEqual(sorted(Object.values(t)));
		// The run's last write to its thread comes from this step, after the thread already reads completed.
		const afterRun = vi.spyOn(pl.resolve<SessionLifecycleService>(SessionLifecycleService)!, "onSettled");
		const reply = await pl.fetchAs("POST", `${threadPath(t.Replied)}/messages`, { text: "I am back" });
		expect(reply.status).toBe(202);
		await eventually(
			async () => afterRun.mock.settledResults.filter((_, i) => afterRun.mock.calls[i]?.[0] === t.Replied).map((r) => r.type),
			(ends) => ends.length === 1 && ends[0] === "fulfilled",
			"the step after the replied thread's new run to finish",
			25_000,
		);
		afterRun.mockRestore();
		const finished = await eventually(
			() => row(t.Replied),
			(r) => r.status === "completed" && r.liveTurn === null && r.teardownAt === null,
			"the replied thread's new run to finish",
			25_000,
		);
		const section = async () =>
			(await pl.api<ThreadFeed>(`/threads/feed?groupId=${g}&limit=100`)).units.find((u) => u.threads.some((x) => x.id === t.Replied))?.section;
		expect(await section()).not.toBe("settled");

		const undone = await unsettleGroup(settled.settled as string);

		expect(undone.ids).toEqual([t.Quiet]);
		expect(undone.left).toEqual([{ id: t.Replied, reason: "ended" }]);
		expect(await row(t.Replied)).toEqual(finished);
		expect(await section()).not.toBe("settled");
	});
});

describe("Processes a finished run left behind", () => {
	const later = () => new Date(Date.now() + 60 * 60_000);
	const teardown = () => pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.teardownDue(later());
	const children: ChildProcess[] = [];
	const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
	const died = (child: ChildProcess) => eventually(async () => alive(child), (a) => !a, "the process to end", 10_000);

	afterEach(() => {
		for (const child of children.splice(0)) child.kill("SIGKILL");
	});

	/** The thread's run folder, with a home that only a released workspace loses. */
	function runFolder(id: string) {
		const home = join(runDirFor(id), "home");
		mkdirSync(home, { recursive: true });
		return { dir: runDirFor(id), home };
	}

	/** A real process, recorded the way a run records what outlives its agent. */
	async function leaveRunning(id: string): Promise<ChildProcess> {
		const { dir } = runFolder(id);
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			stdio: "ignore",
			windowsHide: true,
			// Its own group on POSIX, as an agent has; the record is read from that group.
			detached: process.platform !== "win32",
		});
		children.push(child);
		const pid = child.pid as number;
		writeReceipt(dir, pid, undefined, stampOf(pid));
		await recordLeftovers(dir);
		clearReceipt(dir);
		if (!existsSync(join(dir, "harness.left"))) throw new Error("the running process was not recorded");
		return child;
	}

	it("A single settle's due teardown ends the thread's processes, and a thread reopened inside the window has none ended", async () => {
		const t = await seed(null, [["Stays settled", 40], ["Reopened", 30]]);
		await settleOne(t["Stays settled"]!, true);
		await settleOne(t.Reopened!, true);
		const ends = await leaveRunning(t["Stays settled"]!);
		const stays = await leaveRunning(t.Reopened!);
		await settleOne(t.Reopened!, false);

		await teardown();

		await died(ends);
		expect(alive(stays)).toBe(true);
	});

	it("A group settle's due teardown ends the processes of each thread it settled, and not those of one reopened inside the window", async () => {
		const g = await group("Leftovers");
		const t = await seed(g, [["A", 40], ["B", 30], ["Reopened", 20]]);
		const [a, b, stays] = [await leaveRunning(t.A!), await leaveRunning(t.B!), await leaveRunning(t.Reopened!)];
		await settleGroup(g);
		await settleOne(t.Reopened!, false);

		await teardown();

		await Promise.all([died(a), died(b)]);
		expect(alive(stays)).toBe(true);
	});

	it("A teardown that cannot end the processes keeps its deadline and the workspace, and the next pass finishes it", async () => {
		const g = await group("Cannot end");
		const t = await seed(g, [["A", 40]]);
		const { dir, home } = runFolder(t.A!);
		// A folder where the record belongs can be neither read nor removed as a file.
		mkdirSync(join(dir, "harness.left"));
		const { undoUntil } = await settleGroup(g);

		const { logger } = pl.resolve<ThreadLifecycleService>(ThreadLifecycleService) as unknown as { logger: { warn(line: string): void } };
		const warned = vi.spyOn(logger, "warn").mockImplementation(() => {});
		try {
			await teardown();
			expect(warned.mock.calls.map(([line]) => line.split(" failed: ")[0])).toEqual([`Teardown of ${t.A}`]);
		} finally {
			warned.mockRestore();
		}
		expect([(await row(t.A!)).teardownAt?.toISOString(), existsSync(home)]).toEqual([undoUntil, true]);

		rmdirSync(join(dir, "harness.left"));
		await teardown();
		expect([(await row(t.A!)).teardownAt, existsSync(home)]).toEqual([null, false]);
	});

	it("A thread reopened while the teardown is ending its processes keeps its workspace", async () => {
		const prisma = await pl.prisma();
		const g = await group("Reopened late");
		const t = await seed(g, [["A", 40]]);
		const { dir, home } = runFolder(t.A!);
		await settleGroup(g);
		const wake = await prisma.threadWake.create({
			data: { investigationId: t.A!, kind: "agent", at: new Date("2099-01-01T00:00:00.000Z"), reason: "Look again" },
		});
		// The teardown waits for a record still being written, here until `release`.
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		writeReceipt(dir, process.pid);
		const recorded = recordLeftovers(dir, {
			platform: "win32",
			list: () => held.then(() => []),
			groupAlive: () => false,
			kill: () => {},
			sleep: async () => {},
			identity: () => ({ host: "test", boot: null }),
			startOf: () => null,
		});
		clearReceipt(dir);

		const pass = teardown();
		// Its wakes end just before its processes, so the pass is at or before the wait here.
		await eventually(
			async () => (await prisma.threadWake.findUniqueOrThrow({ where: { id: wake.id } })).state,
			(state) => state === "cancelled",
			"the teardown to end the thread's wake",
			10_000,
		);
		await settleOne(t.A!, false);
		release();
		await Promise.all([pass, recorded]);

		expect([(await row(t.A!)).settledAt, existsSync(home)]).toEqual([null, true]);
	});
});

describe("An Undo of a single settle that names its thread twice", () => {
	it("Is refused and changes nothing, and the same Undo naming it once then works", async () => {
		const t = await seed(null, [["Twice", 40]]);
		const { previous } = await settleOne(t.Twice!, true);
		const before = await row(t.Twice!);
		const undo = (restore: SettleResponse["previous"]) =>
			pl.fetchAs("POST", `/threads/${t.Twice}/settle`, { settled: false, restore });

		const refused = await undo([...previous, ...previous]);
		expect([refused.status, ((await refused.json()) as { message: string }).message]).toEqual([400, "Undo names the same thread twice"]);
		expect(await row(t.Twice!)).toEqual(before);

		expect((await undo(previous)).status).toBe(200);
		expect((await row(t.Twice!)).settledAt).toBeNull();
	});
});

describe("What a group settle tells another window", () => {
	function watchWindow() {
		const frames: LiveChange[] = [];
		const abort = new AbortController();
		void (async () => {
			for await (const change of liveChanges.subscribe(abort.signal)) if (!("reset" in change)) frames.push(change);
		})();
		return { frames, stop: () => abort.abort() };
	}
	async function flushed(w: ReturnType<typeof watchWindow>) {
		liveChanges.noteTopic("threads", randomUUID());
		await eventually(async () => w.frames, (f) => f.some((c) => c.topics.includes("threads")), "the thread list's change window to close", 15_000);
	}

	it("A group settle names the same topics as a single settle: investigations, and no schedules topic of its own", async () => {
		const g = await group("Heard");
		await seed(g, [["A", 40], ["B", 30]]);
		const [single] = Object.values(await seed(null, [["Single", 20]]));
		const attention = pl.resolve<AttentionService>(AttentionService)!;
		const topicsAfter = async (act: () => Promise<unknown>) => {
			// An earlier test's finished run is announced by a background scan. The first call may join one
			// already under way; the second starts after it, so nothing is left to announce.
			await attention.scan();
			await attention.scan();
			const quiet = watchWindow();
			await flushed(quiet);
			quiet.stop();
			const w = watchWindow();
			await act();
			await flushed(w);
			w.stop();
			return w.frames.map((c) => c.topics).filter((t) => !t.includes("threads"));
		};

		const single1 = await topicsAfter(() => settleOne(single!, true));
		const group1 = await topicsAfter(() => settleGroup(g));

		expect(single1).toEqual([["investigations"]]);
		expect(group1).toEqual(single1);
	});
});

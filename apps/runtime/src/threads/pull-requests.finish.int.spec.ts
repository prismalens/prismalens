// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PrFinishInput } from "@prismalens/wire";

import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./__fixtures__/fake-db.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { ThreadWatchesService } from "./thread-watches.service.js";

vi.setConfig({ testTimeout: 5_000 });
afterEach(() => vi.useRealTimers());

type PrFinishResult = {
	state: "confirmed" | "uncertain";
	stateOnly?: boolean;
};

const RUN = "11111111-1111-4111-8111-111111111111";
const KEY = "44444444-4444-4444-8444-444444444444";
const SHA = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const MOVED = "e00000000000000000000000000000000000beef";
const GH = "/repos/cli/cli";
const PR_URL = "https://github.com/cli/cli/pull/14927";
const OTHER_URL = "https://github.com/cli/cli/pull/14928";

type Call = { method: string; path: string; body: unknown; auth?: string };
type Answer = { status?: number; body?: unknown } | "timeout";
type Pull = Record<string, unknown>;

interface Mergeable {
	sha?: string;
	merged?: boolean;
	closed?: boolean;
	push?: boolean;
	merge?: boolean;
	squash?: boolean;
	rebase?: boolean;
}

/** A merge-ready GitHub pull: open, not draft, clean, trunk base, push rights, every method allowed. */
const pullAt =
	(over: Mergeable = {}) =>
	(): Pull => ({
		html_url: PR_URL,
		number: 14927,
		title: "Add guided multi-account setup and evaluation",
		state: over.merged || over.closed ? "closed" : "open",
		auto_merge: null,
		draft: false,
		merged: over.merged === true,
		merged_at: over.merged ? "2026-12-19T10:00:00Z" : null,
		mergeable: true,
		mergeable_state: "clean",
		user: { login: "williammartin", avatar_url: null },
		head: {
			sha: over.sha ?? SHA,
			ref: "williammartin-multiaccount-draft-08-evaluation",
			repo: { full_name: "cli/cli" },
		},
		base: {
			ref: "trunk",
			repo: {
				permissions: { push: over.push ?? true },
				allow_merge_commit: over.merge ?? true,
				allow_squash_merge: over.squash ?? true,
				allow_rebase_merge: over.rebase ?? true,
			},
		},
		requested_reviewers: [],
		requested_teams: [],
	});

const completedChecks = {
	total_count: 1,
	check_runs: [
		{
			name: "test",
			status: "completed",
			conclusion: "success",
			app: { name: "GitHub Actions", owner: { avatar_url: null } },
		},
	],
};

/** A host that answers each GitHub read by path, so the order the service reads in does not matter. */
function scriptedHost(script: {
	pull: () => Pull;
	merge?: Answer[];
	viewer?: string | null;
}) {
	const calls: Call[] = [];
	const merge = [...(script.merge ?? [{ status: 200, body: { merged: true } }])];
	const impl = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const headers = Object.fromEntries(
			Object.entries((init?.headers ?? {}) as Record<string, string>).map(
				([k, v]) => [k.toLowerCase(), v],
			),
		);
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		calls.push({ method, path: url.pathname, body, auth: headers.authorization });
		const json = (b: unknown, status = 200) =>
			new Response(JSON.stringify(b), {
				status,
				headers: { "content-type": "application/json" },
			});
		if (url.pathname === `${GH}/pulls/14927/merge` && method === "PUT") {
			const next = merge.length > 1 ? merge.shift() : merge[0];
			if (next === "timeout") throw new TypeError("fetch failed: timeout");
			return json(next?.body ?? {}, next?.status ?? 200);
		}
		if (method !== "GET") return new Response("not found", { status: 404 });
		if (url.pathname === `${GH}/pulls/14927`) return json(script.pull());
		if (url.pathname === "/user")
			return script.viewer === null
				? json({}, 401)
				: json({ login: script.viewer ?? "octocat" });
		if (url.pathname === `${GH}/pulls/14927/reviews`) return json([]);
		if (url.pathname === `${GH}/commits/${SHA}/check-runs`)
			return json(completedChecks);
		if (url.pathname === `${GH}/commits/${SHA}/status`)
			return json({ state: "success", total_count: 0, statuses: [] });
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	return {
		impl,
		calls,
		puts: () => calls.filter((c) => c.method === "PUT"),
		pullReads: () =>
			calls.filter((c) => c.method === "GET" && c.path === `${GH}/pulls/14927`)
				.length,
	};
}

async function setup(
	host: ReturnType<typeof scriptedHost>,
	opts: {
		token?: boolean;
		prStatus?: boolean;
		otherOpenPr?: boolean;
		openedHere?: boolean;
		thread?: Record<string, unknown>;
		wakes?: Record<string, unknown>[];
		cronJobs?: Record<string, unknown>[];
		queueItems?: Record<string, unknown>[];
		treeWaits?: Record<string, unknown>[];
	} = {},
) {
	const db = fakeDb({
		repositories: [
			{
				id: "repo-cli",
				sourceKind: "url",
				url: "https://github.com/cli/cli.git",
				connectionId: null,
				metadata: JSON.stringify({ credentialConnectionId: "conn-1" }),
			},
		],
		threadRuns: [
			{
				id: RUN,
				workspace: null,
				repositoryId: "repo-cli",
				agentPlan: null,
				status: "completed",
				lastTurnOutcome: "answered",
				error: null,
				settledAt: null,
				...opts.thread,
			},
		],
		wakes: opts.wakes,
		cronJobs: opts.cronJobs,
		queueItems: opts.queueItems,
		treeWaits: opts.treeWaits,
		settings:
			opts.prStatus === false
				? [{ key: "threads.context", value: JSON.stringify({ prStatus: false }) }]
				: [],
	});
	const credentials = {
		remoteCredential: vi.fn(async () => ({
			effectiveUrl: "https://github.com/cli/cli.git",
			authorization: (url: string, scheme: string) =>
				opts.token === false
					? undefined
					: url.startsWith("https://github.com/") && scheme === "bearer"
						? "Bearer tok-123"
						: undefined,
		})),
	};
	const threadRuns = {
		onEventsAppended: vi.fn(),
		lastEventSeq: vi.fn(async () => 41),
		appendEvents: vi.fn(async () => ({ inserted: 1, duplicates: 0 })),
	};
	const svc = new PullRequestsService(
		db as never,
		credentials as never,
		threadRuns as never,
		host.impl,
	);
	const base = {
		threadId: RUN,
		repositoryId: "repo-cli",
		host: "github",
		repo: "cli/cli",
		number: 14927,
		source: "agent",
		headSha: SHA,
		detail: JSON.stringify({
			account: "octocat",
			...(opts.openedHere ? { openedHere: true } : {}),
		}),
	};
	const row = await db.pullRequest.create({ data: { ...base, url: PR_URL } });
	if (opts.otherOpenPr)
		await db.pullRequest.create({
			data: { ...base, url: OTHER_URL, number: 14928, state: "open" },
		});
	const finish = (over: Partial<PrFinishInput> = {}): Promise<PrFinishResult> =>
		svc.finish({
			id: RUN,
			prId: row.id,
			account: "octocat",
			headSha: SHA,
			baseRef: "trunk",
			method: "squash",
			action: "merge",
			confirmKey: KEY,
			...over,
		});
	const settledAt = async () => {
		const found = await db.thread.findUnique({ where: { id: RUN } });
		return (found as { settledAt?: Date | null } | null)?.settledAt ?? null;
	};
	const saveDetail = (patch: Record<string, unknown>) => {
		const saved = db.prs.find((p) => p.id === row.id);
		if (!saved) throw new Error("no pull request row");
		saved.detail = JSON.stringify({
			...JSON.parse(saved.detail ?? "{}"),
			...patch,
		});
	};
	return { svc, db, finish, settledAt, saveDetail, prId: row.id };
}

describe("PullRequestsService.finish: merge on GitHub", () => {
	it("sends one PUT /pulls/14927/merge carrying the confirmed sha and method, and answers confirmed", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish } = await setup(host);
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(host.puts()).toEqual([
			{
				method: "PUT",
				path: `${GH}/pulls/14927/merge`,
				body: { sha: SHA, merge_method: "squash" },
				auth: "Bearer tok-123",
			},
		]);
	});

	it.each(["merge", "squash", "rebase"] as const)(
		"passes method %s as merge_method",
		async (method) => {
			const host = scriptedHost({ pull: pullAt() });
			const { finish } = await setup(host);
			await expect(finish({ method })).resolves.toEqual({ state: "confirmed" });
			expect(host.puts().map((c) => c.body)).toEqual([
				{ sha: SHA, merge_method: method },
			]);
		},
	);

	it("a head that moved since the confirmation is a conflict and sends no merge", async () => {
		const host = scriptedHost({ pull: pullAt({ sha: MOVED }) });
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "CONFLICT" });
		expect(host.puts()).toEqual([]);
	});

	it("a base retargeted between the confirmed read and the second read before the PUT is a conflict and sends no merge", async () => {
		let reads = 0;
		const host = scriptedHost({
			pull: () => {
				reads += 1;
				const pull = pullAt()();
				if (reads === 1) return pull;
				return { ...pull, base: { ...(pull.base as object), ref: "release" } };
			},
		});
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "CONFLICT" });
		expect(host.pullReads()).toBe(2);
		expect(host.puts()).toEqual([]);
	});

	it("a host 409 (head modified) is a conflict, not uncertain", async () => {
		const host = scriptedHost({
			pull: pullAt(),
			merge: [{ status: 409, body: { message: "Head branch was modified." } }],
		});
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "CONFLICT" });
		expect(host.puts()).toHaveLength(1);
	});

	it("a host 405 refusal (not mergeable) is shown as a denial", async () => {
		const host = scriptedHost({
			pull: pullAt(),
			merge: [{ status: 405, body: { message: "Required status check is expected." } }],
		});
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(host.puts()).toHaveLength(1);
	});

	it("a viewer without push rights on the base repository is a denial and sends no merge", async () => {
		const host = scriptedHost({ pull: pullAt({ push: false }) });
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(host.puts()).toEqual([]);
	});

	it.each([
		{ method: "merge", allowed: { merge: false } },
		{ method: "squash", allowed: { squash: false } },
		{ method: "rebase", allowed: { rebase: false } },
	] as const)(
		"method $method that the repository disallows is a denial and sends no merge",
		async ({ method, allowed }) => {
			const host = scriptedHost({ pull: pullAt(allowed) });
			const { finish } = await setup(host);
			await expect(finish({ method })).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(host.puts()).toEqual([]);
		},
	);

	it("the same confirm key submitted twice in a row merges once and answers confirmed both times", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish } = await setup(host);
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(host.puts()).toHaveLength(1);
	});

	it("the same confirm key submitted at once merges once", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish } = await setup(host);
		const [a, b] = await Promise.all([finish(), finish()]);
		expect([a, b]).toEqual([{ state: "confirmed" }, { state: "confirmed" }]);
		expect(host.puts()).toHaveLength(1);
	});

	it("a timeout answers uncertain; the retry with the same key reads the PR fresh, finds it merged and sends no second PUT", async () => {
		let merged = false;
		const host = scriptedHost({
			pull: () => pullAt({ merged })(),
			merge: ["timeout"],
		});
		const { finish } = await setup(host);
		await expect(finish()).resolves.toEqual({ state: "uncertain" });
		merged = true; // the host applied the merge after the answer was lost
		const readsBefore = host.pullReads();
		await expect(finish()).resolves.toEqual({
			state: "confirmed",
			stateOnly: true,
		});
		expect(host.pullReads()).toBeGreaterThan(readsBefore);
		expect(host.puts()).toHaveLength(1);
	});

	it("a same-key replay keeps stateOnly after a second key confirmed, and reads the host no more", async () => {
		const OTHER_KEY = "55555555-5555-4555-8555-555555555555";
		let merged = false;
		const host = scriptedHost({
			pull: () => pullAt({ merged })(),
			merge: ["timeout"],
		});
		const { finish } = await setup(host);
		await expect(finish()).resolves.toEqual({ state: "uncertain" });
		merged = true;
		await expect(finish()).resolves.toEqual({
			state: "confirmed",
			stateOnly: true,
		});
		await expect(finish({ confirmKey: OTHER_KEY })).resolves.toEqual({
			state: "confirmed",
			stateOnly: true,
		});
		const readsBefore = host.pullReads();
		await expect(finish()).resolves.toEqual({
			state: "confirmed",
			stateOnly: true,
		});
		expect(host.pullReads()).toBe(readsBefore);
		expect(host.puts()).toHaveLength(1);
	});

	it.each([
		{ saved: { complete: false }, why: "an incomplete saved read" },
		{ saved: { stale: true }, why: "a stale saved read" },
	])(
		"a timeout retried with the same key reconciles a merged PR as confirmed despite $why",
		async ({ saved }) => {
			let merged = false;
			const host = scriptedHost({
				pull: () => pullAt({ merged })(),
				merge: ["timeout"],
			});
			const { finish, saveDetail } = await setup(host);
			await expect(finish()).resolves.toEqual({ state: "uncertain" });
			merged = true;
			saveDetail(saved);
			await expect(finish()).resolves.toEqual({
				state: "confirmed",
				stateOnly: true,
			});
			expect(host.puts()).toHaveLength(1);
		},
	);

	it("after a failed read and the host's recovery, asking reads again so the approved merge runs", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { svc, finish, saveDetail, prId } = await setup(host);
		saveDetail({ stale: true, complete: false });
		const watches = new ThreadWatchesService({} as never, svc, {} as never, {} as never, {} as never);
		await watches.toFinish(RUN, { prId, headSha: SHA, baseRef: "trunk", account: "octocat", method: "squash", action: "merge", confirmKey: KEY });
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(host.puts()).toHaveLength(1);
	});

	it("with Follow pull requests off, asking to finish an incomplete pull request names it and calls no host", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { svc, saveDetail, prId } = await setup(host, { prStatus: false });
		saveDetail({ stale: true, complete: false });
		const watches = new ThreadWatchesService({} as never, svc, {} as never, {} as never, {} as never);
		await expect(
			watches.toFinish(RUN, { prId, headSha: SHA, baseRef: "trunk", account: "octocat", method: "squash", action: "merge", confirmKey: KEY }),
		).resolves.toEqual({
			action: { kind: "merge", host: "github", number: 14927, repo: "cli/cli" },
		});
		expect(host.calls).toEqual([]);
	});

	it("a signed-out host (no credential) is a denial and sends nothing", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish } = await setup(host, { token: false });
		await expect(finish()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(host.puts()).toEqual([]);
	});

	it("a host account other than the confirmed one is a denial and sends nothing", async () => {
		const host = scriptedHost({ pull: pullAt(), viewer: "someone-else" });
		const { finish } = await setup(host);
		await expect(finish()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(host.puts()).toEqual([]);
	});
});

describe("PullRequestsService.finish: disable auto-merge", () => {
	it("a PR closed on the host with auto_merge null is a conflict, not confirmed, and sends no host write", async () => {
		const host = scriptedHost({ pull: pullAt({ closed: true }) });
		const { finish } = await setup(host);
		await expect(finish({ action: "disable" })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(host.calls.filter((c) => c.method !== "GET")).toEqual([]);
	});
});

describe("PullRequestsService.finish: settling the owning thread", () => {
	it("a confirmed merge with another open PR on the thread leaves the thread unsettled", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt } = await setup(host, {
			otherOpenPr: true,
			openedHere: true,
		});
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toBeNull();
	});

	it("a confirmed merge of a PR the thread only mentioned (source agent, openedHere absent) leaves the thread unsettled", async () => {
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt } = await setup(host);
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toBeNull();
	});

	it("a confirmed merge of the thread's only open PR settles that thread at the clock's time and says which merge did it", async () => {
		const at = new Date("2026-12-19T10:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"], now: at });
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt, db } = await setup(host, { openedHere: true });
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toEqual(at);
		expect(
			await db.thread.findUnique({ where: { id: RUN } }),
		).toMatchObject({ settledBy: '{"by":"merge","pr":14927}', settleEnds: null });
	});

	it("names the pull request that merged last, not the first one linked", async () => {
		vi.useFakeTimers({
			toFake: ["Date"],
			now: new Date("2026-12-19T10:00:00.000Z"),
		});
		const host = scriptedHost({ pull: pullAt() });
		const { finish, db } = await setup(host, { openedHere: true });
		const [last] = db.prs;
		// Linked first, and merged a day before.
		db.prs.unshift({
			...last,
			id: "pr-earlier",
			url: OTHER_URL,
			number: 14928,
			state: "merged",
			createdAt: new Date("2026-12-01T00:00:00.000Z"),
			detail: JSON.stringify({
				openedHere: true,
				settlePending: true,
				mergeSeenAt: "2026-12-18T10:00:00.000Z",
			}),
		});
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(
			await db.thread.findUnique({ where: { id: RUN } }),
		).toMatchObject({ settledBy: '{"by":"merge","pr":14927}' });
	});

	it("a thread settled before its latest activity settles again on a confirmed merge of its only open PR", async () => {
		const at = new Date("2026-12-19T10:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"], now: at });
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt } = await setup(host, {
			openedHere: true,
			thread: {
				settledAt: new Date("2026-12-01T00:00:00.000Z"),
				lastActivityAt: new Date("2026-12-18T00:00:00.000Z"),
			},
		});
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toEqual(at);
	});

	it("a thread settled after its latest activity keeps its settled time", async () => {
		const before = new Date("2026-12-18T00:00:00.000Z");
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt } = await setup(host, {
			openedHere: true,
			thread: {
				settledAt: before,
				lastActivityAt: new Date("2026-12-01T00:00:00.000Z"),
			},
		});
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toEqual(before);
	});

	it.each([
		{
			why: "a pending wake",
			wakes: [{ id: "w1", threadId: RUN, state: "pending" }],
		},
		{
			why: "a wait for another thread",
			treeWaits: [{ threadId: RUN, targetId: "other" }],
		},
		{
			why: "a cron with a fire to come",
			cronJobs: [
				{
					id: "c1",
					threadId: RUN,
					nextAt: new Date("2026-12-20T00:00:00.000Z"),
					pendingSince: null,
				},
			],
		},
		{
			why: "a cron with a fire waiting",
			cronJobs: [
				{
					id: "c2",
					threadId: RUN,
					nextAt: null,
					pendingSince: new Date("2026-12-19T09:00:00.000Z"),
				},
			],
		},
		{
			why: "a message waiting in its line",
			queueItems: [{ id: "q1", threadId: RUN, state: "waiting" }],
		},
	])(
		"a confirmed merge of the only open PR leaves the thread unsettled while it has $why",
		async ({ wakes, cronJobs, queueItems, treeWaits }) => {
			const host = scriptedHost({ pull: pullAt() });
			const { finish, settledAt } = await setup(host, {
				openedHere: true,
				wakes,
				cronJobs,
				queueItems,
				treeWaits,
			});
			await expect(finish()).resolves.toEqual({ state: "confirmed" });
			expect(await settledAt()).toBeNull();
		},
	);

	const stopped = new Date("2026-12-19T09:30:00.000Z");
	it.each([
		{
			why: "a wake that Stop paused",
			wakes: [
				{
					id: "w1",
					threadId: RUN,
					state: "pending",
					stoppedAt: stopped,
				},
			],
		},
		{
			why: "a cron that Stop paused",
			cronJobs: [
				{
					id: "c1",
					threadId: RUN,
					nextAt: new Date("2026-12-20T00:00:00.000Z"),
					pendingSince: stopped,
					stoppedAt: stopped,
				},
			],
		},
		{
			why: "a cron the person switched off",
			cronJobs: [
				{
					id: "c2",
					threadId: RUN,
					nextAt: new Date("2026-12-20T00:00:00.000Z"),
					pendingSince: null,
					pausedAt: stopped,
				},
			],
		},
	])(
		"a confirmed merge of the only open PR settles a thread that has only $why",
		async ({ wakes, cronJobs }) => {
			const at = new Date("2026-12-19T10:00:00.000Z");
			vi.useFakeTimers({ toFake: ["Date"], now: at });
			const host = scriptedHost({ pull: pullAt() });
			const { finish, settledAt } = await setup(host, {
				openedHere: true,
				wakes,
				cronJobs,
			});
			await expect(finish()).resolves.toEqual({ state: "confirmed" });
			expect(await settledAt()).toEqual(at);
		},
	);

	it("a cron with no fire to come and none waiting does not hold the thread open", async () => {
		const at = new Date("2026-12-19T10:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"], now: at });
		const host = scriptedHost({ pull: pullAt() });
		const { finish, settledAt } = await setup(host, {
			openedHere: true,
			cronJobs: [
				{ id: "c3", threadId: RUN, nextAt: null, pendingSince: null },
			],
		});
		await expect(finish()).resolves.toEqual({ state: "confirmed" });
		expect(await settledAt()).toEqual(at);
	});
});

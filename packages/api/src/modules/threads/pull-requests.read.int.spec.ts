// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PRVIEW 1 (X9): what the panel is told about a read. A PR carries `complete: true` only when
 * every part of it was read; a partial or failed refresh keeps the last good read, its time,
 * and says it is incomplete. Seam: PullRequestsService.list().
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./__fixtures__/fake-db.js";
import { type FakeRoute, fakeHost, hostFixture } from "./__fixtures__/fake-host.js";
import { PullRequestsService } from "./pull-requests.service.js";

vi.setConfig({ testTimeout: 5_000 });

const RUN = "11111111-1111-4111-8111-111111111111";
const SHA = "d43c4e3ad3c34332c803a568f85f116e3ee58f19";
const GH = "/repos/cli/cli";
const PR_URL = "https://github.com/cli/cli/pull/14927";
const CHECKS = `${GH}/commits/${SHA}/check-runs?per_page=100`;

const routes = (over: Record<string, FakeRoute> = {}): Record<string, FakeRoute> => ({
	[`${GH}/pulls/14927`]: { body: hostFixture("github-pull") },
	[`${GH}/pulls/14927/reviews?per_page=100&page=1`]: { body: hostFixture("github-reviews") },
	[CHECKS]: { body: hostFixture("github-check-runs") },
	[`${GH}/commits/${SHA}/status`]: { body: { state: "success", statuses: [] } },
	...over,
});

const forty = () => ({
	total_count: 40,
	check_runs: Array.from({ length: 40 }, (_, i) => ({
		id: 9000 + i,
		name: `job-${String(i + 1).padStart(2, "0")}`,
		status: "completed",
		conclusion: i < 2 ? "skipped" : "success",
		head_sha: SHA,
		app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
		html_url: `https://github.com/cli/cli/actions/runs/${9000 + i}/job/1`,
	})),
});

function setup(initial: Record<string, FakeRoute>) {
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
		investigations: [{ id: RUN, workspace: null, repositoryId: "repo-cli", agentPlan: null }],
		settings: [],
	});
	const origFindUnique = db.pullRequest.findUnique;
	(db.pullRequest as any).findUnique = async ({ where }: any) =>
		where.id ? (db.prs.find((p) => p.id === where.id) ?? null) : origFindUnique({ where });
	(db.pullRequest as any).updateMany = async ({ where, data }: any) => {
		let count = 0;
		for (const p of db.prs)
			if (!where.url || p.url === where.url) {
				Object.assign(p, data);
				count++;
			}
		return { count };
	};
	let writes = 0;
	const update = db.pullRequest.update;
	(db.pullRequest as any).update = async (args: any) => {
		writes++;
		return update(args);
	};
	let current = initial;
	const calls: string[] = [];
	/** What happens while a request to the host is out. */
	const hook: { during?: () => void } = {};
	const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
		calls.push(String(input));
		await hook.during?.();
		return fakeHost(current).impl(input, init);
	}) as typeof fetch;
	const appended: CanonicalEvent[] = [];
	const dispatch: {
		onRunSettled(): void;
		askFacts?: (id: string, ask: { command: string; cwd: string }) => Promise<{ action?: object }>;
	} = { onRunSettled: () => {} };
	Object.assign(db.investigationEvent, { findFirst: async () => null });
	const svc = new PullRequestsService(
		db as never,
		{
			remoteCredential: vi.fn(async () => ({
				effectiveUrl: "https://github.com/cli/cli.git",
				authorization: (url: string, scheme: string) =>
					url.startsWith("https://github.com/") && scheme === "bearer" ? "Bearer tok-123" : undefined,
			})),
		} as never,
		{
			onEventsAppended: vi.fn(),
			lastEventSeq: vi.fn(async () => 1),
			appendEvents: vi.fn(async (_i: string, e: CanonicalEvent[]) => {
				appended.push(...e);
				return { inserted: e.length, duplicates: 0 };
			}),
		} as never,
		fetchImpl,
		undefined,
		undefined,
		dispatch as never,
	);
	/** Another refresh's write: a new row, so one already loaded stays as it was. */
	const save = (data: object) => {
		db.prs[0] = Object.assign({}, db.prs[0], data);
	};
	return { svc, dispatch, setRoutes: (r: Record<string, FakeRoute>) => (current = r), calls, hook, save, writes: () => writes };
}

afterEach(() => vi.useRealTimers());

describe("what an agent's merge acts on", () => {
	it("a pull request the agent opened a moment ago is read from its host once, so the ask names it", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "pl-ask-pr-"));
		execFileSync("git", ["init", "-q"], { cwd });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/cli/cli.git"], { cwd });
		const pull = { ...(hostFixture("github-pull") as { title: string; head: { ref: string } }), base: { ref: "trunk" } };
		const { svc, dispatch, calls } = setup(routes({ [`${GH}/pulls/14927`]: { body: pull } }));
		svc.onModuleInit();
		await svc.readAgentEvents(RUN, [{ kind: "agent_step", text: `Opened ${PR_URL}` } as CanonicalEvent]);
		const ask = () => dispatch.askFacts?.(RUN, { command: "gh pr merge 14927 --squash", cwd });
		const { action } = (await ask()) ?? {};
		expect(action).toMatchObject({
			kind: "merge",
			number: 14927,
			title: pull.title,
			head: pull.head.ref,
			base: "trunk",
			method: "squash",
		});
		const read = calls.length;
		await ask();
		expect(calls.length).toBe(read);
		await rm(cwd, { recursive: true, force: true });
	});
});

describe("an agent's merge while its host is slow", () => {
	it("shows what the command says, and the thread's list is whole once the host answers", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "pl-ask-pr-"));
		execFileSync("git", ["init", "-q"], { cwd });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/cli/cli.git"], { cwd });
		const { svc, dispatch, hook } = setup(routes());
		let answer = () => {};
		hook.during = () => new Promise<void>((done) => (answer = done));
		svc.onModuleInit();
		await svc.readAgentEvents(RUN, [{ kind: "agent_step", text: `Opened ${PR_URL}` } as CanonicalEvent]);
		const { action } =
			(await dispatch.askFacts?.(RUN, { command: "gh pr merge 14927 --repo cli/cli --squash --delete-branch", cwd })) ?? {};
		expect(action).toEqual({
			kind: "merge",
			host: "github",
			repository: "cli/cli",
			repositoryUrl: "https://github.com/cli/cli",
			number: 14927,
			url: PR_URL,
			method: "squash",
			deletesBranch: true,
		});
		hook.during = undefined;
		answer();
		const { title } = hostFixture("github-pull") as { title: string };
		await vi.waitFor(async () => expect((await svc.stored(RUN))[0]?.title).toBe(title));
		await rm(cwd, { recursive: true, force: true });
	});
});

describe("PullRequestsService.list: completeness of a read (PRVIEW 1)", () => {
	it("a read of every part says complete: true, stamped with the read time", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T10:00:00.000Z") });
		const { svc } = setup(routes());
		await svc.linkFromUser(RUN, PR_URL);
		const [pr] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(pr?.complete).toBe(true);
		expect(pr?.fetchedAt).toBe("2026-03-01T10:00:00.000Z");
	});

	it("40 checks come through whole: 40 runs, total 40, the two skipped ones flagged, complete: true", async () => {
		const { svc } = setup(routes({ [CHECKS]: { body: forty() } }));
		await svc.linkFromUser(RUN, PR_URL);
		const [pr] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(pr?.checkRuns).toHaveLength(40);
		expect(pr?.checks).toEqual({ state: "passing", total: 40, failed: 0, pending: 0, skipped: 2 });
		expect(pr?.checkRuns?.filter((r) => r.skipped).map((r) => r.name)).toEqual(["job-01", "job-02"]);
		expect(pr?.complete).toBe(true);
	});

	it("partial: the check-runs call fails, the rest answers; complete is false and checks are never passing", async () => {
		const { svc } = setup(routes({ [CHECKS]: { status: 500 } }));
		await svc.linkFromUser(RUN, PR_URL);
		const [pr] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(pr?.complete).toBe(false);
		expect(pr?.checks.state).not.toBe("passing");
		expect(pr?.state).toBe("draft");
	});

	it("stale: a failed refresh keeps the last good read and its fetchedAt, and says complete: false", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T10:00:00.000Z") });
		const { svc, setRoutes } = setup(routes({ [CHECKS]: { body: forty() } }));
		await svc.linkFromUser(RUN, PR_URL);
		const [good] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(good?.fetchedAt).toBe("2026-03-01T10:00:00.000Z");
		setRoutes({});
		vi.setSystemTime(new Date("2026-03-01T10:30:00.000Z"));
		const [stale] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(stale?.fetchedAt).toBe("2026-03-01T10:00:00.000Z");
		expect(stale?.checkRuns).toHaveLength(40);
		expect(stale?.complete).toBe(false);
	});

	it("never read: a PR the host has not answered about is complete: false with fetchedAt null", async () => {
		const { svc } = setup({});
		await svc.linkFromUser(RUN, PR_URL);
		const [pr] = (await svc.list(RUN, { force: true })).pullRequests;
		expect(pr).toMatchObject({ fetchedAt: null, complete: false });
	});
});

// Every PullRequest write tells open pages to list again, so a write per failed read is a loop.
describe("PullRequestsService.list: a host that keeps failing", () => {
	const later = (seconds: number) =>
		vi.setSystemTime(new Date(Date.parse("2026-03-01T10:30:00.000Z") + seconds * 1_000));

	async function failing(first: Record<string, FakeRoute>) {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T10:00:00.000Z") });
		const t = setup(first);
		await t.svc.linkFromUser(RUN, PR_URL);
		t.setRoutes({});
		later(0);
		await t.svc.list(RUN, { force: true });
		const [reads, writes] = [t.calls.length, t.writes()];
		return { ...t, since: () => ({ reads: t.calls.length - reads, writes: t.writes() - writes }) };
	}

	for (const [name, first] of [
		["read before", routes()],
		["never read", {}],
	] as const)
		it(`a PR ${name}: listing again within 60 s neither asks the host nor writes the row`, async () => {
			const t = await failing(first);
			for (const second of [1, 2, 3, 59]) {
				later(second);
				const [pr] = (await t.svc.list(RUN)).pullRequests;
				expect(pr?.complete).toBe(false);
			}
			expect(t.since()).toEqual({ reads: 0, writes: 0 });
		});

	it("after 60 s the host is asked once more, and a PR already marked stale is not written again", async () => {
		const t = await failing(routes());
		later(60);
		await t.svc.list(RUN);
		await t.svc.list(RUN);
		expect(t.since()).toEqual({ reads: 1, writes: 0 });
	});

	it("a refresh the person asks for reads at once, and the next list keeps what it found", async () => {
		const t = await failing(routes());
		t.setRoutes(routes());
		later(1);
		const [fresh] = (await t.svc.list(RUN, { force: true })).pullRequests;
		expect(fresh).toMatchObject({ complete: true, fetchedAt: "2026-03-01T10:30:01.000Z" });
		const read = t.since();
		later(2);
		const [kept] = (await t.svc.list(RUN)).pullRequests;
		expect(kept).toEqual(fresh);
		expect(t.since()).toEqual(read);
	});

	it("the 60 s count from when the failed read began, however long the host took", async () => {
		const t = await failing(routes());
		t.hook.during = () => later(80);
		later(60);
		await t.svc.list(RUN);
		expect(t.since()).toEqual({ reads: 1, writes: 0 });
		t.hook.during = undefined;
		later(120);
		await t.svc.list(RUN);
		expect(t.since()).toEqual({ reads: 2, writes: 0 });
	});

	it("a failed read answers with what another refresh saved while it waited", async () => {
		const t = await failing(routes());
		const saved = { headSha: "b".repeat(40), fetchedAt: new Date("2026-03-01T10:31:30.000Z") };
		t.hook.during = () => t.save(saved);
		later(100);
		const [pr] = (await t.svc.list(RUN)).pullRequests;
		expect(pr).toMatchObject({ headSha: saved.headSha, fetchedAt: "2026-03-01T10:31:30.000Z" });
	});
});

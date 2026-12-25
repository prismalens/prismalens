// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Following a PR whose branch the agent made after the thread started on main. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CanonicalEvent, DEFAULT_THREAD_CONTEXT_SETTINGS, PR_SUB } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../../test/scenarios/support/scenario-app.js";
import { InvestigationsService } from "../../investigations/investigations.service.js";
import { WakesService } from "../../wakes/wakes.service.js";
import { PullRequestsService } from "../pull-requests.service.js";
import { writeThreadContextSettings } from "../thread-context-settings.js";
import type { PollSnapshot, SnapCheck, SnapItem } from "./derive.js";
import { PrSubscriptionsService } from "./pr-subscriptions.service.js";

vi.mock("./reads.js", async (importOriginal) => {
	const mod = await importOriginal<typeof import("./reads.js")>();
	return { ...mod, readTick: vi.fn() };
});
import { readTick } from "./reads.js";

vi.setConfig({ testTimeout: 10_000 }); // real git and SQLite

const pl = new ScenarioApp();
const root = mkdtempSync(join(tmpdir(), "pl-later-branch-"));
const URL_7 = "https://github.com/acme/subs/pull/7";
const GITLAB_7 = "https://gitlab.com/acme/subs/-/merge_requests/7";
const HOUR = 60 * 60_000;
let folders = 0;
let start = 0;

beforeAll(async () => {
	await pl.boot();
	const prisma = await pl.prisma();
	await prisma.repository.create({
		data: { fullName: "acme/subs", url: "https://github.com/acme/subs.git", sourceKind: "url" },
	});
}, 60_000);

afterAll(async () => {
	await pl.dispose();
	rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
	vi.restoreAllMocks();
	vi.mocked(readTick).mockReset();
	const prisma = await pl.prisma();
	await prisma.threadWake.deleteMany({});
	await prisma.prDelivery.deleteMany({});
	await prisma.prSubscription.deleteMany({});
	await prisma.pullRequest.deleteMany({});
	await prisma.prPoll.deleteMany({});
	await prisma.investigation.deleteMany({});
	await writeThreadContextSettings(prisma, DEFAULT_THREAD_CONTEXT_SETTINGS);
	(await service(PullRequestsService)).forgetRemotes();
	start = Date.now();
});

async function service<T>(type: new (...args: never[]) => T): Promise<T> {
	return pl["app"]!.get(type);
}

/** A minute past the last pass's next poll time, `n` passes in. */
const pass = (n: number) => new Date(start + n * 10 * 60_000);

/** A real git folder on `branch`, and its HEAD. */
function checkout(branch: string): { dir: string; head: string } {
	const dir = join(root, `repo-${++folders}`);
	const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first");
	if (branch !== "main") git("checkout", "-q", "-b", branch);
	return { dir, head: git("rev-parse", "HEAD").trim() };
}

interface ThreadOpts {
	layout?: "single" | "in_place";
	/** The branch the folder is on. */
	live?: string;
	/** The branch stored at the start. */
	recorded?: string;
	from?: string;
	settled?: boolean;
	/** The folder is removed, leaving this as the branch it was last on. */
	goneFrom?: string;
	source?: "agent" | "branch";
	/** The linked PR, when it is not on the thread's own host. */
	url?: string;
}

/** A completed thread stored on main, with one PR the agent wrote. */
async function follower(opts: ThreadOpts = {}) {
	const prisma = await pl.prisma();
	const { dir, head } = checkout(opts.live ?? "feat/later");
	if (opts.goneFrom) rmSync(dir, { recursive: true, force: true });
	const settledAt = new Date(start - HOUR);
	const thread = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title: "later branch",
			lastTurnOutcome: "answered",
			...(opts.settled ? { settledAt, lastActivityAt: settledAt } : {}),
			workspace: JSON.stringify({
				layout: opts.layout ?? "single",
				cwd: dir,
				repos: [
					{
						name: "repo",
						dir,
						sourceKind: "url",
						url: "https://github.com/acme/subs.git",
						subPath: null,
						connectionId: null,
						head,
						branch: opts.recorded ?? "main",
						...(opts.from ? { from: opts.from } : {}),
						...(opts.goneFrom ? { lastBranch: opts.goneFrom } : {}),
						services: [],
					},
				],
			}),
		},
	});
	const pr = await prisma.pullRequest.create({
		data: {
			investigationId: thread.id,
			host: opts.url ? "gitlab" : "github",
			repo: "acme/subs",
			number: 7,
			url: opts.url ?? URL_7,
			title: "Test PR",
			state: "open",
			source: opts.source ?? "agent",
		},
	});
	return { threadId: thread.id, prId: pr.id };
}

const failing = (name: string): SnapCheck => ({ key: `k:${name}`, name, state: "failing", exec: null, url: null });
const comment = (id: number, bot = false): SnapItem => ({
	source: "ic",
	id,
	body: `comment ${id}`,
	bot,
	association: "COLLABORATOR",
	login: bot ? "ci-bot" : "alice",
	createdAt: new Date(start - HOUR).toISOString(),
	link: null,
});

/** What the host answers from now on, checks only when they are asked for; returns the spy on the shared read. */
async function host(
	read: { headRef?: string; headRepo?: string | null; headSha?: string } = {},
	snap: Partial<PollSnapshot> = {},
) {
	const subs = await service(PrSubscriptionsService);
	const headSha = read.headSha ?? "head-1";
	const headRef = read.headRef ?? "feat/later";
	const headRepo = read.headRepo === undefined ? "acme/subs" : read.headRepo;
	const shared = vi
		.spyOn((subs as unknown as { prs: PullRequestsService }).prs, "readShared")
		.mockResolvedValue({
			read: {
				title: "Test PR",
				state: "open",
				author: "author",
				reviewers: [],
				detail: { reviewers: [] },
				headRef,
				headRepo,
				headSha,
				checks: null,
				conflicts: false,
			},
			head: { exists: true, sha: headSha, forcePushed: false },
			req: vi.fn(),
			apiBase: "https://api.github.com",
			viewer: "bot",
			own: [],
		} as never);
	vi.mocked(readTick).mockImplementation(async ({ groups }) => ({
		snap: {
			prUrl: URL_7,
			host: "github",
			state: "open",
			title: "Test PR",
			headSha,
			conflicts: false,
			baseRef: "main",
			items: [],
			issueEvents: [],
			threads: null,
			push: null,
			reviewsFull: false,
			lists: {},
			floors: {},
			...snap,
			checks: groups.has("checks") ? (snap.checks ?? null) : null,
		},
		touched: new Set(),
	}));
	return shared;
}

const tick = async (n: number) => (await service(PrSubscriptionsService)).tick(pass(n));

const subscriptions = async () =>
	(await pl.prisma()).prSubscription.findMany({
		orderBy: { createdAt: "asc" },
		select: { investigationId: true, prId: true, createdBy: true, state: true, endReason: true },
	});
const followed = (t: { threadId: string; prId: string }, over: Record<string, unknown> = {}) => ({
	investigationId: t.threadId,
	prId: t.prId,
	createdBy: "auto",
	state: "active",
	endReason: null,
	...over,
});
const deliveries = async () =>
	(await (await pl.prisma()).prDelivery.findMany({ orderBy: { id: "asc" } })).map((d) => ({
		kind: d.kind,
		check: (JSON.parse(d.payload) as { check?: { name: string } }).check?.name ?? null,
	}));
const wakes = async () => (await pl.prisma()).threadWake.findMany({ where: { kind: "pr_status" } });

/** A PrPoll row from long before, whose cursor saw no check and no comment. */
async function oldCursor() {
	await (await pl.prisma()).prPoll.create({
		data: {
			url: URL_7,
			headSha: "head-1",
			cursor: JSON.stringify({ v: 1, idFloor: {}, recent: {}, checks: {}, headSha: "head-1", parts: ["checks"] }),
			nextPollAt: new Date(0),
		},
	});
}

const OLD = { checks: [failing("build")], items: [comment(1)] };
const NEW = { checks: [failing("build"), failing("lint")], items: [comment(1)] };

describe("following a PR on a branch made after the thread started (ScenarioApp with SQLite)", () => {
	it("subscribes the thread once, createdBy auto, to an open PR on the later-made branch", async () => {
		const t = await follower();
		await host();
		await tick(0);
		await tick(1);
		expect(await subscriptions()).toEqual([followed(t)]);
	});

	it("subscribes once a thread whose folder is gone and whose lastBranch is the PR's head", async () => {
		const t = await follower({ goneFrom: "feat/later" });
		await host();
		await tick(0);
		await tick(1);
		expect(await subscriptions()).toEqual([followed(t)]);
	});

	it("compares headRepo to the repository without regard to case", async () => {
		const t = await follower();
		await host({ headRepo: "ACME/Subs" });
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
	});

	const refused: Array<[string, ThreadOpts, Parameters<typeof host>[0]]> = [
		["the head is in a fork with the same branch name", {}, { headRepo: "fork/subs" }],
		["headRepo is unknown", {}, { headRepo: null }],
		["the head is a different branch", {}, { headRef: "feat/other" }],
		["the head is the default branch", { live: "main" }, { headRef: "main" }],
		["the head is the branch the copy was cut from", { live: "develop", recorded: "develop", from: "develop" }, { headRef: "develop" }],
		["the PR is on another host with the same repository path", { url: GITLAB_7 }, {}],
		["the thread is settled", { settled: true }, {}],
		["an in_place thread's checkout moved to the PR's branch", { layout: "in_place", recorded: "feat/recorded" }, {}],
	];
	it.each(refused)("subscribes nothing when %s", async (_name, opts, read) => {
		await follower(opts);
		await host(read);
		await tick(0);
		expect(await subscriptions()).toEqual([]);
	});

	it("subscribes nothing and reads nothing from the host with Follow pull requests off", async () => {
		await follower();
		await writeThreadContextSettings(await pl.prisma(), { ...DEFAULT_THREAD_CONTEXT_SETTINGS, prStatus: false });
		const shared = await host();
		await tick(0);
		expect(shared.mock.calls).toEqual([]);
		expect(vi.mocked(readTick).mock.calls).toEqual([]);
		expect(await subscriptions()).toEqual([]);
	});

	it("keeps an unfollowed automatic subscription ended on later ticks", async () => {
		const t = await follower();
		await host();
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
		await (await service(PrSubscriptionsService)).unwatchFromUser(t.threadId, t.prId);
		await tick(1);
		await tick(2);
		expect(await subscriptions()).toEqual([followed(t, { state: "ended", endReason: "cancelled_by_user" })]);
	});

	it("adds no automatic subscription after the person ended the one they had made", async () => {
		const t = await follower();
		await host();
		const subs = await service(PrSubscriptionsService);
		const mine = await subs.createFromUser(t.threadId, t.prId);
		await subs.cancelFromUser(t.threadId, mine.id);
		await tick(1);
		await tick(2);
		expect(await subscriptions()).toEqual([
			followed(t, { createdBy: "user", state: "ended", endReason: "cancelled_by_user" }),
		]);
	});

	it.each([
		["a PR never polled before", async () => {}],
		["a PR whose poll cursor is older than the check and comment", oldCursor],
	])("delivers nothing and wakes nothing on following %s, then one delivery and one wake for a new failing check", async (_name, seed) => {
		const t = await follower();
		await seed();
		await host({}, OLD);
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
		expect(await deliveries()).toEqual([]);
		expect(await wakes()).toEqual([]);
		await host({}, NEW);
		await tick(1);
		expect(await deliveries()).toEqual([{ kind: "check", check: "lint" }]);
		expect((await wakes()).map((w) => w.investigationId)).toEqual([t.threadId]);
	});

	it.each([
		["an agent-linked PR never polled before", "agent", async () => {}],
		["an agent-linked PR with an old poll cursor", "agent", oldCursor],
		["a branch-linked PR with an old poll cursor", "branch", oldCursor],
	] as const)("follows %s only once an event read succeeds, telling no old news", async (_name, source, seed) => {
		const t = await follower({ source });
		await seed();
		await host({}, OLD);
		vi.mocked(readTick).mockImplementationOnce(async () => {
			throw new Error("host down");
		});
		await tick(0);
		expect(await subscriptions()).toEqual([]);
		await tick(1);
		expect(await subscriptions()).toEqual([followed(t)]);
		expect(await deliveries()).toEqual([]);
		expect(await wakes()).toEqual([]);
		await host({}, NEW);
		await tick(2);
		expect(await deliveries()).toEqual([{ kind: "check", check: "lint" }]);
		expect((await wakes()).map((w) => w.investigationId)).toEqual([t.threadId]);
	});

	it("adds no automatic subscription when the person stops watching while the events are read", async () => {
		const t = await follower();
		await host();
		const subs = await service(PrSubscriptionsService);
		await subs.createFromUser(t.threadId, t.prId);
		const answer = vi.mocked(readTick).getMockImplementation()!;
		vi.mocked(readTick).mockImplementationOnce(async (input) => {
			await subs.unwatchFromUser(t.threadId, t.prId);
			return answer(input);
		});
		await tick(1);
		await tick(2);
		expect(await subscriptions()).toEqual([
			followed(t, { createdBy: "user", state: "ended", endReason: "cancelled_by_user" }),
		]);
	});

	it("starts no follow when the pass fails to store its cursor, then follows telling no old news", async () => {
		const t = await follower();
		await oldCursor();
		await host({}, OLD);
		const { prisma: raw } = await import("@prismalens/database");
		await raw.$executeRawUnsafe(
			"CREATE TRIGGER refuse_cursor BEFORE UPDATE ON pr_polls BEGIN SELECT RAISE(ABORT, 'refused'); END",
		);
		const warned = vi.spyOn((await service(PrSubscriptionsService))["logger"], "warn").mockImplementation(() => {});
		try {
			await tick(0);
		} finally {
			await raw.$executeRawUnsafe("DROP TRIGGER refuse_cursor");
		}
		expect(warned.mock.calls.map(([line]) => String(line))).toEqual([
			expect.stringMatching(/^PR events for https:\/\/github\.com\/acme\/subs\/pull\/7 failed: [\s\S]*prPoll\.upsert/),
		]);
		expect(await subscriptions()).toEqual([]);
		await tick(1);
		expect(await subscriptions()).toEqual([followed(t)]);
		expect(await deliveries()).toEqual([]);
		expect(await wakes()).toEqual([]);
	});

	it("follows a PR with 1,100 unread comments only once all are read, telling none of them", async () => {
		const t = await follower();
		await (await pl.prisma()).prPoll.create({
			data: {
				url: URL_7,
				headSha: "head-1",
				cursor: JSON.stringify({
					v: 1,
					idFloor: { ic: 0 },
					recent: {},
					checks: {},
					headSha: "head-1",
					parts: ["checks"],
					lists: { comments: { page: 1 } },
				}),
				nextPollAt: new Date(0),
			},
		});
		// One comment a second, all from before the follow.
		const updated = (id: number) => new Date(start - HOUR + id * 1_000).toISOString();
		let count = 1_100;
		const asked: number[] = [];
		const shared = await host();
		const answer = await shared.getMockImplementation()!("", {});
		shared.mockResolvedValue({
			...answer,
			req: async (_method: string, path: string) => {
				if (!path.includes("/issues/7/comments"))
					return Response.json(/check-runs/.test(path) ? { check_runs: [] } : path.includes("graphql") ? { data: {} } : []);
				const query = new URL(path, "https://api.github.com").searchParams;
				const page = Number(query.get("page"));
				asked.push(page);
				const all = Array.from({ length: count }, (_, i) => i + 1).filter((id) => updated(id) >= (query.get("since") ?? ""));
				const ids = all.slice((page - 1) * 100, page * 100);
				return Response.json(
					ids.map((id) => ({
						id,
						body: `comment ${id}`,
						user: { login: "alice", type: "User" },
						author_association: "COLLABORATOR",
						created_at: updated(id),
						updated_at: updated(id),
						html_url: `${URL_7}#issuecomment-${id}`,
					})),
					{ headers: page * 100 < all.length ? { link: `<https://api.github.com/x?page=${page + 1}>; rel="next"` } : {} },
				);
			},
		} as never);
		const real = await vi.importActual<typeof import("./reads.js")>("./reads.js");
		vi.mocked(readTick).mockImplementation(real.readTick);
		await tick(0);
		expect(Math.max(...asked)).toBe(10);
		expect(await subscriptions()).toEqual([]);
		await tick(1);
		expect(Math.max(...asked)).toBe(11);
		expect(await subscriptions()).toEqual([followed(t)]);
		expect(await deliveries()).toEqual([]);
		count = 1_101;
		await tick(2);
		expect(await deliveries()).toEqual([{ kind: "comment", check: null }]);
		expect((await wakes()).map((w) => w.investigationId)).toEqual([t.threadId]);
	});

	it("charges the wake of a followed PR at 1 autonomous unit", async () => {
		await follower();
		await host({}, OLD);
		await tick(0);
		await host({}, NEW);
		await tick(1);
		expect((await wakes()).map((w) => (JSON.parse(w.payload ?? "{}") as { units?: number }).units)).toEqual([1]);
	});

	it("ends the followed subscription with comment_cap after 5 wakes of only bot comments", async () => {
		const t = await follower();
		const prisma = await pl.prisma();
		const investigations = await service(InvestigationsService);
		await host();
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
		const states: string[] = [];
		for (let i = 1; i <= PR_SUB.quietCap; i++) {
			await host({}, { items: [comment(i, true)] });
			await tick(i);
			const wake = await prisma.threadWake.findFirstOrThrow({ where: { kind: "pr_status", state: "pending" } });
			await investigations.appendEvents(t.threadId, [
				{
					kind: "message_received",
					runId: t.threadId,
					branchId: "main",
					path: [],
					seq: i,
					ts: new Date().toISOString(),
					messageIds: [wake.id],
				} as CanonicalEvent,
			]);
			await vi.waitFor(async () =>
				expect(await prisma.prDelivery.count({ where: { state: "delivered" } })).toBe(i),
			);
			await prisma.threadWake.update({ where: { id: wake.id }, data: { state: "done" } });
			states.push((await subscriptions())[0]?.state ?? "missing");
		}
		expect(PR_SUB.quietCap).toBe(5);
		expect(states).toEqual(["active", "active", "active", "active", "ended"]);
		expect(await subscriptions()).toEqual([followed(t, { state: "ended", endReason: "comment_cap" })]);
	});

	it("ends the followed subscription with loop_guard when a check fails on 3 pushes", async () => {
		const t = await follower();
		await host();
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
		const states: string[] = [];
		for (const [i, headSha] of ["head-2", "head-3", "head-4"].entries()) {
			await host({ headSha }, { checks: [failing("build")] });
			await tick(i + 1);
			states.push((await subscriptions())[0]?.state ?? "missing");
		}
		expect(states).toEqual(["active", "active", "ended"]);
		expect(await subscriptions()).toEqual([followed(t, { state: "ended", endReason: "loop_guard" })]);
	});

	it("leaves the wake of a followed PR pending while the thread is paused on a usage limit", async () => {
		const t = await follower();
		await host({}, OLD);
		await tick(0);
		expect(await subscriptions()).toEqual([followed(t)]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.threadId }, data: { status: "failed", endReason: "limited" } });
		await (await service(WakesService)).schedule(t.threadId, "limit", new Date(start + 24 * HOUR), "rate limit", {
			mode: "usage_limit",
		});
		await host({}, NEW);
		await tick(1);
		await (await pl.sessions()).process(pass(2));
		expect((await wakes()).map((w) => w.state)).toEqual(["pending"]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: t.threadId } })).status).toBe("failed");
	});
});

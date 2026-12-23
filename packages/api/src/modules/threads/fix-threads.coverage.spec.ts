// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * #1192 items 1 and 2: a fix thread's coverage of a PR head must survive the starting thread
 * unlinking the PR, and must not depend on how the PR URL was cased.
 * Seam: FixThreadsService.start() writes the fix, FixThreadsService.preview() reads its coverage.
 */
import type { PullRequest } from "@prismalens/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { FixThreadsService } from "./fix-threads.service.js";
import type { PullRequestsService } from "./pull-requests.service.js";
import type { ThreadsService } from "./threads.service.js";

vi.mock("./fix-git.js", () => ({
	checkRef: vi.fn(async () => true),
	fetchHead: vi.fn(async () => ({ ok: true })),
	hasCommit: vi.fn(async () => true),
	pushUrls: vi.fn(async () => []),
}));

const THREAD_A = "11111111-1111-4111-8111-111111111111";
const THREAD_B = "33333333-3333-4333-8333-333333333333";
const PR_A = "22222222-2222-4222-8222-222222222222";
const PR_B = "44444444-4444-4444-8444-444444444444";
const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
const REPO_ID = "repo-uuid-1";
const LOWER_URL = "https://github.com/prismalens/prismalens/pull/10";
const MIXED_URL = "https://github.com/PrismaLens/PrismaLens/pull/10";
const ITEMS = [{ kind: "check" as const, runId: "run-1" }];

const prAt = (id: string, url: string, repo: string): PullRequest =>
	({
		id,
		host: "github",
		url,
		repo,
		number: 10,
		title: "Fix bug",
		state: "open",
		review: "none",
		checks: "failing",
		conflicts: false,
		tone: "warn",
		headSha: HEAD_SHA,
		headRef: "feat/bugfix",
		headRepo: repo,
		baseRef: "main",
		checkRuns: [
			{
				id: "run-1",
				name: "unit-tests",
				state: "failing",
				appName: "GitHub Actions",
				group: "123",
				url: "https://github.com/prismalens/prismalens/actions/runs/123",
			},
		],
		reviewThreads: [],
	}) as unknown as PullRequest;

interface Row {
	id: string;
	url: string;
	investigationId: string;
}
interface Child {
	id: string;
	parentId: string;
	title: string;
	status: string;
	harness: string;
	triggerReason: string;
	createdAt: Date;
	completedAt: Date | null;
	incidentId: null;
	scheduleId: null;
}

/** Stateful fakes: rows and children persist across start() and preview(), as in the database. */
function world(rows: Row[], prs: Record<string, PullRequest>) {
	const links = [...rows];
	const children: Child[] = [];
	const prisma = {
		setting: {
			findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
				where.key === "threads.context"
					? { key: where.key, value: JSON.stringify({ prStatus: true }) }
					: null,
			),
		},
		investigation: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				where.id === THREAD_A || where.id === THREAD_B
					? {
							id: where.id,
							repositoryId: REPO_ID,
							harness: "claude",
							model: "opus",
							effort: "high",
							accessLevel: "supervised",
						}
					: null,
			),
			findMany: vi.fn(async ({ where }: any) =>
				children.filter((c) => {
					const parents = where?.parentId?.in;
					if (parents && !parents.includes(c.parentId)) return false;
					const prefix = where?.triggerReason?.startsWith;
					return !prefix || c.triggerReason.startsWith(prefix);
				}),
			),
			updateMany: vi.fn(async () => ({ count: 0 })),
		},
		repository: {
			findUnique: vi.fn(async () => ({
				id: REPO_ID,
				fullName: "prismalens/prismalens",
				sourceKind: "folder",
				plain: false,
				members: [],
				url: "/path/to/repo",
			})),
		},
		pullRequest: {
			findMany: vi.fn(async ({ where }: any) =>
				links.filter((r) => !where?.url || r.url === where.url),
			),
		},
		job: {
			findUnique: vi.fn(async ({ where }: any) =>
				children.some((c) => c.id === where.investigationId)
					? { id: `job-${where.investigationId}` }
					: null,
			),
		},
	};
	const pullRequests = {
		one: vi.fn(async (_t: string, prId: string) => prs[prId] ?? null),
		refreshOne: vi.fn(async (_t: string, prId: string) => prs[prId] ?? null),
		remotes: vi.fn(async () => [
			{ host: "github.com", repo: "prismalens/prismalens", repositoryId: REPO_ID },
		]),
		forgetRemotes: vi.fn(),
		ownPrIds: vi.fn(async () => links.map((r) => r.id)),
		checkLog: vi.fn(async () => ({ step: "test", lines: ["boom"], unavailable: null })),
	};
	const threads = {
		start: vi.fn(async (_input: unknown, placement: any) => {
			children.push({
				id: "fix-child",
				parentId: placement.parentId,
				title: placement.title,
				status: "running",
				harness: "claude",
				triggerReason: `action:${placement.actionId}`,
				createdAt: new Date(),
				completedAt: null,
				incidentId: null,
				scheduleId: null,
			});
			return { investigation: { id: "fix-child" } };
		}),
	};
	const service = new FixThreadsService(
		prisma as unknown as PrismaService,
		pullRequests as unknown as PullRequestsService,
		threads as unknown as ThreadsService,
	);
	return {
		service,
		unlink: (prId: string) => {
			const at = links.findIndex((r) => r.id === prId);
			links.splice(at, 1);
		},
		startFrom: async (threadId: string, prId: string) => {
			const preview = await service.preview({ id: threadId, prId, items: ITEMS });
			await service.start({
				id: threadId,
				prId,
				items: ITEMS,
				digest: preview.digest as string,
			});
		},
	};
}

describe("FixThreadsService.coverage after the starting thread unlinks the PR (#1192 item 1)", () => {
	beforeEach(() => vi.clearAllMocks());

	it("control: while both threads link the PR, a fix started from A covers the check for B", async () => {
		const w = world(
			[
				{ id: PR_A, url: LOWER_URL, investigationId: THREAD_A },
				{ id: PR_B, url: LOWER_URL, investigationId: THREAD_B },
			],
			{
				[PR_A]: prAt(PR_A, LOWER_URL, "prismalens/prismalens"),
				[PR_B]: prAt(PR_B, LOWER_URL, "prismalens/prismalens"),
			},
		);
		await w.startFrom(THREAD_A, PR_A);
		const seen = await w.service.preview({ id: THREAD_B, prId: PR_B, items: ITEMS });
		expect(seen.refusal).toBeNull();
		expect(seen.covered.map((c) => [c.label, c.link.id])).toEqual([["unit-tests · GitHub Actions", "fix-child"]]);
	});

	it("after thread A unlinks the PR, B still sees the check covered by A's fix on the same head", async () => {
		const w = world(
			[
				{ id: PR_A, url: LOWER_URL, investigationId: THREAD_A },
				{ id: PR_B, url: LOWER_URL, investigationId: THREAD_B },
			],
			{
				[PR_A]: prAt(PR_A, LOWER_URL, "prismalens/prismalens"),
				[PR_B]: prAt(PR_B, LOWER_URL, "prismalens/prismalens"),
			},
		);
		await w.startFrom(THREAD_A, PR_A);
		w.unlink(PR_A);
		const seen = await w.service.preview({ id: THREAD_B, prId: PR_B, items: ITEMS });
		expect(seen.refusal).toBeNull();
		expect(seen.covered.map((c) => [c.label, c.link.id])).toEqual([["unit-tests · GitHub Actions", "fix-child"]]);
	});

	it("after the unlink, a second Start from B on the same head is not offered a duplicate fix", async () => {
		const w = world(
			[
				{ id: PR_A, url: LOWER_URL, investigationId: THREAD_A },
				{ id: PR_B, url: LOWER_URL, investigationId: THREAD_B },
			],
			{
				[PR_A]: prAt(PR_A, LOWER_URL, "prismalens/prismalens"),
				[PR_B]: prAt(PR_B, LOWER_URL, "prismalens/prismalens"),
			},
		);
		await w.startFrom(THREAD_A, PR_A);
		w.unlink(PR_A);
		const seen = await w.service.preview({ id: THREAD_B, prId: PR_B, items: ITEMS });
		expect(seen.items).toEqual([]);
	});
});

describe("FixThreadsService.coverage with differently-cased GitHub addresses (#1192 item 2)", () => {
	beforeEach(() => vi.clearAllMocks());

	it("B linked as .../PrismaLens/PrismaLens/pull/10 sees the fix A started from .../prismalens/prismalens/pull/10", async () => {
		const w = world(
			[
				{ id: PR_A, url: LOWER_URL, investigationId: THREAD_A },
				{ id: PR_B, url: MIXED_URL, investigationId: THREAD_B },
			],
			{
				[PR_A]: prAt(PR_A, LOWER_URL, "prismalens/prismalens"),
				[PR_B]: prAt(PR_B, MIXED_URL, "PrismaLens/PrismaLens"),
			},
		);
		await w.startFrom(THREAD_A, PR_A);
		const seen = await w.service.preview({ id: THREAD_B, prId: PR_B, items: ITEMS });
		expect(seen.covered.map((c) => [c.label, c.link.id])).toEqual([["unit-tests · GitHub Actions", "fix-child"]]);
	});

	it("the reverse: A linked mixed-case, B lower-case, A's fix still covers B", async () => {
		const w = world(
			[
				{ id: PR_A, url: MIXED_URL, investigationId: THREAD_A },
				{ id: PR_B, url: LOWER_URL, investigationId: THREAD_B },
			],
			{
				[PR_A]: prAt(PR_A, MIXED_URL, "PrismaLens/PrismaLens"),
				[PR_B]: prAt(PR_B, LOWER_URL, "prismalens/prismalens"),
			},
		);
		await w.startFrom(THREAD_A, PR_A);
		const seen = await w.service.preview({ id: THREAD_B, prId: PR_B, items: ITEMS });
		expect(seen.covered.map((c) => [c.label, c.link.id])).toEqual([["unit-tests · GitHub Actions", "fix-child"]]);
	});
});

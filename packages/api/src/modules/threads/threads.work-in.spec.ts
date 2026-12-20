// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where a new thread works (#1024): the user's checkout only on a local git project, under its lease. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const lease = vi.hoisted(() => ({
	checkoutRoot: vi.fn(async (_: string): Promise<string | null> => "/code/shop"),
	checkoutBusy: vi.fn(async () => false),
	takeLease: vi.fn(async () => {}),
	checkoutWorktrees: vi.fn(
		async (_: string): Promise<Array<{ path: string; branch: string | null }>> => [
			{ path: "/code/shop-fix", branch: "fix/cart" },
		],
	),
}));
vi.mock("../../infrastructure/dispatch/checkout-lease.js", async (real) => ({
	...(await real<object>()),
	...lease,
}));

// A path the disk would resolve: an alias of the worktree git lists.
const disk = vi.hoisted(() => ({
	canonical: vi.fn(async (p: string): Promise<string | null> =>
		p === "/alias/shop-fix" ? "/code/shop-fix" : p,
	),
	access: vi.fn(async (_: string): Promise<void> => {
		throw Object.assign(new Error("no such file"), { code: "ENOENT" });
	}),
}));
vi.mock("../../infrastructure/dispatch/folder-lock.js", async (real) => ({
	...(await real<object>()),
	canonical: disk.canonical,
}));
vi.mock("node:fs/promises", async (real) => ({
	...(await real<object>()),
	access: disk.access,
}));

const { ThreadsService } = await import("./threads.service.js");
type TreePlacement = import("./threads.service.js").TreePlacement;

const REPO = "11111111-1111-4111-8111-111111111111";
const RUN = "44444444-4444-4444-8444-444444444444";
const TX = {
	repository: {
		findUnique: vi.fn(
			async (): Promise<Record<string, unknown>> => ({
				id: REPO,
				sourceKind: "folder",
				plain: false,
				url: "/code/shop",
				workIn: null,
				updatedAt: new Date("2026-11-03T00:00:00Z"),
			}),
		),
		update: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
	},
	investigation: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
	checkoutLease: { findMany: vi.fn(async () => []) },
};

describe("Work in: This checkout or New worktree (#1024)", () => {
	let repo: Record<string, unknown>;
	let settings: string | null;
	let prisma: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
	let dispatch: Record<string, ReturnType<typeof vi.fn>>;
	let startOrGet: ReturnType<typeof vi.fn>;
	const start = (over: Record<string, unknown> = {}, tree?: TreePlacement) =>
		new ThreadsService(
			prisma as never,
			{ startOrGet } as never,
			dispatch as never,
			{
				getSettings: async () => ({}),
				resolveSelection: vi.fn(async () => ({ runnable: true, harness: "claude-code" })),
				ensureReady: vi.fn(async () => ({ ready: true })),
			} as never,
			{} as never,
			{} as never,
			{ consume: async () => "none", withDrafts: async () => new Set() } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
			{ rowGlyphs: async () => new Map() } as never,
			{} as never,
		).start(
			{
				subject: { kind: "project", repositoryId: REPO },
				text: "Rename the retry helper",
				...over,
			},
			tree,
		);
	const job = () => dispatch.enqueueThreadJob?.mock.calls[0]?.[0];

	beforeEach(() => {
		vi.clearAllMocks();
		repo = {
			id: REPO,
			sourceKind: "folder",
			plain: false,
			url: "/code/shop",
			workIn: null,
			updatedAt: new Date("2026-11-03T00:00:00Z"),
		};
		TX.repository.findUnique.mockImplementation(async () => repo);
		TX.repository.update.mockImplementation(async () => repo);
		startOrGet = vi.fn(
			async (dto: { onCreate?: (tx: unknown, id: string) => Promise<void> }) => {
				await dto.onCreate?.(TX, RUN);
				return { investigation: { id: RUN }, created: true };
			},
		);
		settings = null;
		prisma = {
			repository: {
				findUnique: vi.fn(async () => repo),
				update: vi.fn(async () => repo),
			},
			setting: {
				findUnique: vi.fn(async () => (settings ? { value: settings } : null)),
			},
		};
		dispatch = {
			threadRunOf: vi.fn(async () => ({
				subject: "project",
				repositoryId: REPO,
				serviceId: null,
				name: "shop",
				repos: [],
			})),
			enqueueThreadJob: vi.fn(async () => "job-1"),
			freeCheckout: vi.fn(async () => {}),
			startAdmitted: vi.fn(async () => {}),
		};
	});

	it("a person's choice takes the checkout's lease, rides with the job and is remembered", async () => {
		await start({ workIn: "checkout" });
		// A lease an ended run's gone agent left is freed first, outside the transaction.
		expect(dispatch.freeCheckout).toHaveBeenCalledWith("/code/shop");
		expect(lease.checkoutBusy).toHaveBeenCalledWith(TX, "/code/shop", RUN);
		expect(lease.takeLease).toHaveBeenCalledWith(TX, "/code/shop", RUN);
		expect(job().thread.checkout).toBe("/code/shop");
		expect(dispatch.enqueueThreadJob?.mock.calls[0]?.[1]).toBe(TX);
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
		expect(TX.repository.update).toHaveBeenCalledWith({
			where: { id: REPO },
			data: { workIn: "checkout" },
		});
		expect(prisma.repository?.update).not.toHaveBeenCalled();
	});

	it("a stand-in workIn runs this thread but is never remembered: rememberWorkIn false", async () => {
		await start({ workIn: "checkout", rememberWorkIn: false });
		expect(job().thread.checkout).toBe("/code/shop");
		expect(lease.takeLease).toHaveBeenCalledWith(TX, "/code/shop", RUN);
		expect(TX.repository.update).not.toHaveBeenCalled();
		expect(prisma.repository?.update).not.toHaveBeenCalled();
	});

	it("a stand-in worktree workIn is not remembered either", async () => {
		await start({ workIn: "worktree", rememberWorkIn: false });
		expect(job().thread.checkout).toBeUndefined();
		expect(TX.repository.update).not.toHaveBeenCalled();
		expect(prisma.repository?.update).not.toHaveBeenCalled();
	});

	it("remembers a workIn when rememberWorkIn is true or absent", async () => {
		await start({ workIn: "checkout", rememberWorkIn: true });
		expect(TX.repository.update).toHaveBeenCalledTimes(1);
		expect(TX.repository.update).toHaveBeenCalledWith({
			where: { id: REPO },
			data: { workIn: "checkout" },
		});
		vi.clearAllMocks();
		await start({ workIn: "worktree" });
		expect(TX.repository.update).toHaveBeenCalledWith({
			where: { id: REPO },
			data: { workIn: "worktree" },
		});
	});

	it("a checkout that cannot be read right now is retryable, not reported gone", async () => {
		const { CheckoutUnreadable } = await import(
			"../../infrastructure/dispatch/checkout-lease.js"
		);
		lease.checkoutRoot.mockRejectedValueOnce(new CheckoutUnreadable("Try again in a moment."));
		await expect(start({ workIn: "checkout" })).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
			message: "Try again in a moment.",
		});
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("a start that dies when threadRunOf rejects never enters onCreate or queues a job", async () => {
		dispatch.threadRunOf?.mockRejectedValueOnce(new Error("disk gone"));
		await expect(start({ workIn: "checkout" })).rejects.toThrow("disk gone");
		expect(startOrGet).not.toHaveBeenCalled();
		expect(lease.takeLease).not.toHaveBeenCalled();
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();
	});

	it("a job that could not be queued rejects with INTERNAL_SERVER_ERROR without postcommit, and a queued one calls startAdmitted", async () => {
		dispatch.enqueueThreadJob?.mockResolvedValueOnce(null);
		await expect(start({ workIn: "checkout" })).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "The thread could not be queued. Try again.",
		});
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();

		dispatch.enqueueThreadJob?.mockRejectedValueOnce(new Error("queue down"));
		await expect(start({ workIn: "checkout" })).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "The thread could not be queued. Try again.",
		});
		expect(dispatch.startAdmitted).not.toHaveBeenCalled();

		await start({ workIn: "checkout" });
		expect(dispatch.startAdmitted).toHaveBeenCalledTimes(1);
		expect(dispatch.startAdmitted).toHaveBeenCalledWith(RUN);
	});

	it("a thread an agent starts is marked byAgent and never takes, leases or remembers the checkout", async () => {
		repo.workIn = "checkout";
		settings = JSON.stringify({ settleAfterDays: 3, newThreadsWorkIn: "checkout" });
		await start(
			{ workIn: "checkout" },
			{
				parentId: "55555555-5555-4555-8555-555555555555",
				rootId: "55555555-5555-4555-8555-555555555555",
				role: "child",
				depth: 1,
				title: "Look at the retry helper",
				actionId: "66666666-6666-4666-8666-666666666666",
				origin: { kind: "person" as const },
			},
		);
		expect(job().thread.byAgent).toBe(true);
		expect(job().thread.checkout).toBeUndefined();
		expect(lease.checkoutRoot).not.toHaveBeenCalled();
		expect(lease.takeLease).not.toHaveBeenCalled();
		expect(dispatch.freeCheckout).not.toHaveBeenCalled();
		expect(TX.repository.update).not.toHaveBeenCalled();
		expect(prisma.repository?.update).not.toHaveBeenCalled();
	});

	it("a person's thread carries no byAgent mark", async () => {
		await start({ workIn: "checkout" });
		expect(job().thread.byAgent).toBeUndefined();
	});

	it("a second thread in a held checkout is refused and offered a new worktree", async () => {
		lease.checkoutBusy.mockResolvedValueOnce(true);
		await expect(start({ workIn: "checkout" })).rejects.toThrow(
			/already working in this checkout.*new worktree/,
		);
		expect(lease.takeLease).not.toHaveBeenCalled();
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
	});

	it("a new project starts on New worktree; the project's remembered choice, then Settings, change that", async () => {
		await start();
		expect(lease.checkoutRoot).not.toHaveBeenCalled();
		expect(job().thread.checkout).toBeUndefined();
		expect(TX.repository.update).not.toHaveBeenCalled();
		expect(prisma.repository?.update).not.toHaveBeenCalled();

		vi.clearAllMocks();
		settings = JSON.stringify({ settleAfterDays: 3, newThreadsWorkIn: "checkout" });
		await start();
		expect(job().thread.checkout).toBe("/code/shop");

		vi.clearAllMocks();
		repo.workIn = "worktree";
		await start();
		expect(job().thread.checkout).toBeUndefined();

		vi.clearAllMocks();
		settings = null;
		repo.workIn = "checkout";
		await start();
		expect(job().thread.checkout).toBe("/code/shop");
	});

	it("only a local git project works in its checkout: a URL, a plain folder or no project is refused", async () => {
		repo = { ...repo, sourceKind: "url", url: "https://example.com/a/b.git" };
		await expect(start({ workIn: "checkout" })).rejects.toThrow(/local git repository/);
		repo = { ...repo, sourceKind: "folder", plain: true };
		await expect(start({ workIn: "checkout" })).rejects.toThrow(/local git repository/);
		// A remembered choice never forces a URL project into a checkout it does not have.
		repo = { ...repo, sourceKind: "url", plain: false, workIn: "checkout" };
		await start();
		expect(lease.checkoutRoot).not.toHaveBeenCalled();
		await expect(
			new ThreadsService(
				prisma as never,
				{} as never,
				dispatch as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
			).start({ subject: { kind: "none" }, text: "hi", workIn: "checkout" }),
		).rejects.toThrow(/local git repository/);
	});

	it("a checkout that is gone is refused before the thread starts", async () => {
		lease.checkoutRoot.mockResolvedValueOnce(null);
		await expect(start({ workIn: "checkout" })).rejects.toThrow(
			/gone or is not a git repository/,
		);
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
	});
});

describe("Work in: an existing worktree of the project", () => {
	let repo: Record<string, unknown>;
	let prisma: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
	let dispatch: Record<string, ReturnType<typeof vi.fn>>;
	const start = (over: Record<string, unknown> = {}) =>
		new ThreadsService(
			prisma as never,
			{
				startOrGet: vi.fn(
					async (dto: { onCreate?: (tx: unknown, id: string) => Promise<void> }) => {
						await dto.onCreate?.(TX, RUN);
						return { investigation: { id: RUN }, created: true };
					},
				),
			} as never,
			dispatch as never,
			{
				getSettings: async () => ({}),
				resolveSelection: vi.fn(async () => ({ runnable: true, harness: "claude-code" })),
				ensureReady: vi.fn(async () => ({ ready: true })),
			} as never,
			{} as never,
			{} as never,
			{ consume: async () => "none", withDrafts: async () => new Set() } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
			{ rowGlyphs: async () => new Map() } as never,
			{} as never,
		).start({
			subject: { kind: "project", repositoryId: REPO },
			text: "Look at the cart fix",
			...over,
		});
	const job = () => dispatch.enqueueThreadJob?.mock.calls[0]?.[0];

	beforeEach(() => {
		vi.clearAllMocks();
		repo = {
			id: REPO,
			sourceKind: "folder",
			plain: false,
			url: "/code/shop",
			workIn: "checkout",
			updatedAt: new Date("2026-11-03T00:00:00Z"),
		};
		TX.repository.findUnique.mockImplementation(async () => repo);
		TX.repository.update.mockImplementation(async () => repo);
		prisma = {
			repository: {
				findUnique: vi.fn(async () => repo),
				update: vi.fn(async () => repo),
			},
			setting: { findUnique: vi.fn(async () => null) },
		};
		dispatch = {
			threadRunOf: vi.fn(async () => ({
				subject: "project",
				repositoryId: REPO,
				serviceId: null,
				name: "shop",
				repos: [],
			})),
			enqueueThreadJob: vi.fn(async () => "job-1"),
			freeCheckout: vi.fn(async () => {}),
			startAdmitted: vi.fn(async () => {}),
		};
	});

	it("works in that worktree, borrowed under its own lease as the checkout is, never in the project's checkout", async () => {
		await start({ worktree: "/code/shop-fix" });
		expect(lease.checkoutWorktrees).toHaveBeenCalledWith("/code/shop");
		expect(dispatch.freeCheckout).toHaveBeenCalledWith("/code/shop-fix");
		expect(lease.checkoutBusy).toHaveBeenCalledWith(TX, "/code/shop-fix", RUN);
		expect(lease.takeLease).toHaveBeenCalledWith(TX, "/code/shop-fix", RUN);
		expect(job().thread.checkout).toBe("/code/shop-fix");
		expect(lease.checkoutRoot).not.toHaveBeenCalled();
	});

	it("leaves the project's remembered workIn alone, even when it remembers the checkout", async () => {
		await start({ worktree: "/code/shop-fix" });
		expect(TX.repository.update).not.toHaveBeenCalled();
		expect(prisma.repository?.update).not.toHaveBeenCalled();
	});

	it("finds the worktree by the path the disk names, so an alias of it is the same worktree", async () => {
		await start({ worktree: "/alias/shop-fix" });
		expect(job().thread.checkout).toBe("/code/shop-fix");
	});

	it("answers CONFLICT, naming the path, for one that is not a worktree of the project any more", async () => {
		await expect(start({ worktree: "/code/elsewhere" })).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				"/code/elsewhere is not a worktree of this project any more. Pick another, or start in a new worktree.",
		});
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(lease.takeLease).not.toHaveBeenCalled();
	});

	it("answers CONFLICT for the project's own checkout: the list holds only its other trees", async () => {
		lease.checkoutWorktrees.mockResolvedValueOnce([]);
		await expect(start({ worktree: "/code/shop" })).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				"/code/shop is not a worktree of this project any more. Pick another, or start in a new worktree.",
		});
	});

	it("takes a path git listed exactly as given, without resolving it on disk", async () => {
		await start({ worktree: "/code/shop-fix" });
		expect(disk.canonical).not.toHaveBeenCalled();
		expect(disk.access).not.toHaveBeenCalled();
		expect(job().thread.checkout).toBe("/code/shop-fix");
	});

	it("answers SERVICE_UNAVAILABLE, not CONFLICT, when the disk cannot resolve a path that still exists", async () => {
		const message = "Couldn't read /code/slow-tree just now. Try again.";
		disk.canonical.mockResolvedValueOnce(null);
		disk.access.mockResolvedValueOnce(undefined);
		await expect(start({ worktree: "/code/slow-tree" })).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
			message,
		});
		disk.canonical.mockResolvedValueOnce(null);
		disk.access.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
		await expect(start({ worktree: "/code/slow-tree" })).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
			message,
		});
		expect(disk.access).toHaveBeenCalledWith("/code/slow-tree");
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
		expect(lease.takeLease).not.toHaveBeenCalled();
	});

	it("answers CONFLICT, as before, when the path is not on disk at all", async () => {
		disk.canonical.mockResolvedValueOnce(null);
		disk.access.mockRejectedValueOnce(Object.assign(new Error("no such file"), { code: "ENOENT" }));
		await expect(start({ worktree: "/code/gone-tree" })).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				"/code/gone-tree is not a worktree of this project any more. Pick another, or start in a new worktree.",
		});
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
	});

	it("refuses a second thread in a worktree another is working in, offering a new worktree", async () => {
		lease.checkoutBusy.mockResolvedValueOnce(true);
		await expect(start({ worktree: "/code/shop-fix" })).rejects.toThrow(
			/already working in this checkout.*new worktree/,
		);
		expect(lease.takeLease).not.toHaveBeenCalled();
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
	});

	it("answers SERVICE_UNAVAILABLE with git's message when the worktrees cannot be listed", async () => {
		lease.checkoutWorktrees.mockRejectedValueOnce(new Error("git timed out"));
		await expect(start({ worktree: "/code/shop-fix" })).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
			message: "git timed out",
		});
	});

	it("answers BAD_REQUEST for a URL project, a plain folder and a thread with no project", async () => {
		const message = "Only a project on a local git repository can work in its checkout.";
		repo = { ...repo, sourceKind: "url", url: "https://example.com/a/b.git" };
		await expect(start({ worktree: "/code/shop-fix" })).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message,
		});
		repo = { ...repo, sourceKind: "folder", plain: true };
		await expect(start({ worktree: "/code/shop-fix" })).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message,
		});
		await expect(
			start({ subject: { kind: "none" }, worktree: "/code/shop-fix" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST", message });
		expect(lease.checkoutWorktrees).not.toHaveBeenCalled();
		expect(dispatch.enqueueThreadJob).not.toHaveBeenCalled();
	});
});

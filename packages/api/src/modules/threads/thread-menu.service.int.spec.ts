// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Quote } from "@prismalens/contracts";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { ThreadMenuService } from "./thread-menu.service.js";
import { ThreadTreeService } from "../thread-tree/thread-tree.service.js";
import { ThreadsService } from "./threads.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 273 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

async function createThread(title = "test thread", status = "completed", over: Record<string, unknown> = {}): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status,
			title,
			lastTurnOutcome: "answered",
			...over,
		},
	});
	return row.id;
}

describe("ThreadMenuService (#1101 category 20)", () => {
	it("pin sets and clears pinnedAt without changing updatedAt", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("pin-test-thread", "completed");
		const original = await prisma.investigation.findUnique({
			where: { id: threadId },
		});
		expect(original?.pinnedAt).toBe(null);
		const initialUpdatedAt = original!.updatedAt;

		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;

		// Pin thread
		await menuService.pin(threadId, true);
		const pinnedRow = await prisma.investigation.findUnique({
			where: { id: threadId },
		});
		expect(pinnedRow?.pinnedAt).not.toBe(null);
		expect(pinnedRow?.updatedAt.getTime()).toBe(initialUpdatedAt.getTime());

		// Unpin thread
		await menuService.pin(threadId, false);
		const unpinnedRow = await prisma.investigation.findUnique({
			where: { id: threadId },
		});
		expect(unpinnedRow?.pinnedAt).toBe(null);
		expect(unpinnedRow?.updatedAt.getTime()).toBe(initialUpdatedAt.getTime());
	});

	it("archive on a running thread throws CONFLICT", async () => {
		const threadId = await createThread("running-thread", "running");
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;

		await expect(menuService.archive(threadId, true)).rejects.toMatchObject({
			code: "CONFLICT",
			message: "Stop the thread before you archive it.",
		});
	});

	it("archive then feed() leaves it out unless archived:true", async () => {
		const threadId = await createThread("archive-feed-thread", "completed");
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;

		// Archive thread
		await menuService.archive(threadId, true);

		// Default feed call (archived not set / false)
		const normalFeed = await threadsService.feed({ limit: 50, cursor: 0 });
		const foundInNormal = normalFeed.units.some((u: any) =>
			u.threads.some((t: any) => t.id === threadId),
		);
		expect(foundInNormal).toBe(false);

		// Feed with archived: true
		const archivedFeed = await threadsService.feed({ limit: 50, cursor: 0, archived: true });
		const foundInArchived = archivedFeed.units.some((u: any) =>
			u.threads.some((t: any) => t.id === threadId),
		);
		expect(foundInArchived).toBe(true);
	});

	it("feed({limited:true}) lists only the threads a usage limit holds now, however old", async () => {
		const prisma = await pl.prisma();
		const wake = (investigationId: string, state: string) =>
			prisma.threadWake.create({
				data: { investigationId, kind: "limit", at: new Date(), reason: "limit", state, payload: JSON.stringify({ mode: "rate_limited" }) },
			});
		const heldId = await createThread("held by its limit", "failed", { updatedAt: new Date(Date.now() - 5 * 24 * 60 * 60_000) });
		await wake(heldId, "pending");
		const wentOnId = await createThread("went on after its limit", "completed");
		await wake(wentOnId, "done");
		await createThread("never limited", "completed");

		const body = await pl.api<{ units: { threads: { id: string }[] }[]; nextCursor: number | null }>(
			"/threads/feed?limited=true&limit=1",
		);

		expect(body.units.flatMap((u) => u.threads.map((t) => t.id))).toEqual([heldId]);
		expect(body.nextCursor).toBe(null);
	});

	it.each([
		["every hold", "", "behind 501 newer"],
		["a search with a wildcard", "&search=100%25", "100% behind 501 newer"],
	])("feed({limited:true}) reaches a held thread behind 501 newer ones that went on: %s", async (_name, query, title) => {
		const prisma = await pl.prisma();
		const heldId = await createThread(title, "failed", { updatedAt: new Date(Date.now() - 6 * 24 * 60 * 60_000) });
		const newer = Array.from({ length: 501 }, () => randomUUID());
		await prisma.investigation.createMany({
			data: newer.map((id) => ({ id, kind: "chat", status: "completed", title: "100% went on", lastTurnOutcome: "answered" })),
		});
		const wake = (investigationId: string, state: string) => ({ investigationId, kind: "limit", at: new Date(), reason: "limit", state, payload: JSON.stringify({ mode: "rate_limited" }) });
		await prisma.threadWake.createMany({ data: [wake(heldId, "pending"), ...newer.map((id) => wake(id, "done"))] });

		const body = await pl.api<{ units: { threads: { title: string }[] }[]; nextCursor: number | null }>(
			`/threads/feed?limited=true&limit=100${query}`,
		);
		await prisma.investigation.deleteMany({ where: { id: { in: [heldId, ...newer] } } });

		expect(body.units.flatMap((u) => u.threads.map((t) => t.title)).filter((t) => t !== "held by its limit")).toEqual([title]);
		expect(body.nextCursor).toBe(null);
	}, 30_000);

	it("unarchive clears archivedAt without changing updatedAt", async () => {
		const prisma = await pl.prisma();
		const threadId = await createThread("unarchive-test-thread", "completed");
		const original = await prisma.investigation.findUnique({
			where: { id: threadId },
		});
		const initialUpdatedAt = original!.updatedAt;

		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const archived = await menuService.archive(threadId, true);
		expect(archived.id).toBe(threadId);

		const unarchived = await menuService.archive(threadId, false);
		expect(unarchived).toEqual({ id: threadId, at: null });

		const unarchivedRow = await prisma.investigation.findUnique({
			where: { id: threadId },
		});
		expect(unarchivedRow?.archivedAt).toBeNull();
		expect(unarchivedRow?.updatedAt.getTime()).toBe(initialUpdatedAt.getTime());
	});

	it("refuses pin on a missing thread with NOT_FOUND", async () => {
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		await expect(
			menuService.pin("00000000-0000-0000-0000-000000000000", true),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
			message: "Thread not found",
		});
	});

	it("refuses archive on a missing thread with NOT_FOUND", async () => {
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		await expect(
			menuService.archive("00000000-0000-0000-0000-000000000000", true),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
			message: "Thread not found",
		});
	});
});

describe("ThreadMenuService fork", () => {
	it("refuses fork on a missing thread with NOT_FOUND", async () => {
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		await expect(
			menuService.fork(
				"00000000-0000-0000-0000-000000000000",
				"fork",
				"carry on",
			),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
			message: "Thread not found",
		});
	});

	it("forks a project thread preserving repository, quotes, access level, harness, model, and effort", async () => {
		const prisma = await pl.prisma();
		const repo = await prisma.repository.create({
			data: {
				fullName: `org/r-${randomUUID()}`,
				sourceKind: "url",
				url: `https://example.test/${randomUUID()}.git`,
			},
		});
		const parentId = await createThread("Parent Title", "completed", {
			repositoryId: repo.id,
			accessLevel: "full-access",
			harness: "claude-code",
			model: "opus",
			effort: "high",
		});
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;
		const startSpy = vi.spyOn(threadsService, "start").mockResolvedValueOnce({
			investigationId: "fork-res-1",
			jobId: "job-1",
			queued: true,
		});

		const quoteId = randomUUID();
		const quote: Quote = {
			source: {
				threadId: quoteId,
				kind: "transcript",
			},
			text: "quoted text",
		};
		const text = "First line of fork\nSecond line";
		const res = await menuService.fork(parentId, "fork", text, [quote]);
		expect(res).toEqual({
			investigationId: "fork-res-1",
			jobId: "job-1",
			queued: true,
		});

		expect(startSpy).toHaveBeenCalledTimes(1);
		const [input, tree] = startSpy.mock.calls[0]!;
		expect(input).toEqual({
			subject: { kind: "project", repositoryId: repo.id },
			text: "First line of fork\nSecond line",
			quotes: [quote],
			accessLevel: "full-access",
			harness: "claude-code",
			model: "opus",
			effort: "high",
		});
		expect(tree!.parentId).toBe(parentId);
		expect(tree!.rootId).toBeNull();
		expect(tree!.role).toBe("fork");
		expect(tree!.depth).toBe(0);
		expect(tree!.title).toBe("First line of fork");
		expect(tree!.actionId.length).toBe(36);
	});

	it("a fork that names a level starts at it, not at the parent's (COMP1)", async () => {
		const parentId = await createThread("level-parent", "completed", {
			accessLevel: "full-access",
		});
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;
		const startSpy = vi.spyOn(threadsService, "start").mockResolvedValueOnce({
			investigationId: "fork-level-1",
			jobId: "job-1",
			queued: true,
		});
		startSpy.mockClear();

		await menuService.fork(parentId, "fork", "carry on", undefined, {
			accessLevel: "auto",
		} as never);

		expect(startSpy).toHaveBeenCalledTimes(1);
		expect(startSpy.mock.calls[0]![0]).toEqual({
			subject: { kind: "none" },
			text: "carry on",
			accessLevel: "auto",
		});
		startSpy.mockRestore();
	});

	it.each([
		{
			name: "the parent's own harness keeps the parent's login and carries the one-turn consent",
			choice: { harness: "claude-code", acceptRating: true } as const,
			expected: { subject: { kind: "none" }, text: "carry on", harness: "claude-code", agentInstance: "work-login", acceptRating: true },
		},
		{
			name: "a different harness takes no login and no consent from the parent",
			choice: { harness: "codex" } as const,
			expected: { subject: { kind: "none" }, text: "carry on", harness: "codex" },
		},
	])("a fork that names $name", async ({ choice, expected }) => {
		const parentId = await createThread(`harness-parent-${randomUUID()}`, "completed", {
			harness: "claude-code",
			agentInstance: "work-login",
		});
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;
		const startSpy = vi.spyOn(threadsService, "start").mockResolvedValueOnce({
			investigationId: "fork-harness-1",
			jobId: "job-1",
			queued: true,
		});
		startSpy.mockClear();

		await menuService.fork(parentId, "fork", "carry on", undefined, choice);

		expect(startSpy).toHaveBeenCalledTimes(1);
		expect(startSpy.mock.calls[0]![0]).toStrictEqual(expected);
		startSpy.mockRestore();
	});

	it("starts a side question on a thread with no subject falling back to default title when parent title is whitespace", async () => {
		const parentId = await createThread("   ", "completed");
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;
		const startSpy = vi.spyOn(threadsService, "start").mockResolvedValueOnce({
			investigationId: "side-res-1",
			jobId: "job-1",
			queued: true,
		});

		const text = "Single line side question";
		const res = await menuService.fork(parentId, "side", text);
		expect(res).toEqual({
			investigationId: "side-res-1",
			jobId: "job-1",
			queued: true,
		});

		expect(startSpy).toHaveBeenCalledTimes(1);
		const [input, tree] = startSpy.mock.calls[0]!;
		expect(input).toEqual({
			subject: { kind: "none" },
			text: "Single line side question",
		});
		expect(tree!.parentId).toBe(parentId);
		expect(tree!.rootId).toBeNull();
		expect(tree!.role).toBe("side question");
		expect(tree!.depth).toBe(0);
		expect(tree!.title).toBe("Single line side question");
		expect(tree!.actionId.length).toBe(36);
	});

	it("forks a thread with no subject and truncates title at eighty characters", async () => {
		const parentId = await createThread("No subject thread", "completed");
		const menuService = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		const threadsService = pl.resolve<ThreadsService>(ThreadsService)!;
		const startSpy = vi.spyOn(threadsService, "start").mockResolvedValueOnce({
			investigationId: "none-res-1",
			jobId: "job-1",
			queued: true,
		});

		const longLine = "a".repeat(100);
		const res = await menuService.fork(parentId, "fork", longLine);
		expect(res).toEqual({
			investigationId: "none-res-1",
			jobId: "job-1",
			queued: true,
		});

		expect(startSpy).toHaveBeenCalledTimes(1);
		const [input, tree] = startSpy.mock.calls[0]!;
		expect(input).toEqual({
			subject: { kind: "none" },
			text: longLine,
		});
		expect(tree!.parentId).toBe(parentId);
		expect(tree!.rootId).toBeNull();
		expect(tree!.role).toBe("fork");
		expect(tree!.depth).toBe(0);
		expect(tree!.title).toBe("a".repeat(80));
		expect(tree!.actionId.length).toBe(36);
	});
});

describe("side questions stay hidden until kept (#1101 sheet §2)", () => {
	const feedIds = async (search: string) => {
		const threads = pl.resolve<ThreadsService>(ThreadsService)!;
		const feed = await threads.feed({ search, cursor: 0, limit: 100 });
		return feed.units.flatMap((u) => u.threads.map((t) => t.id));
	};

	it("leaves a side question out of the list and its thread's started list, and Keep as thread lists it as a sibling forked from it (2cc93e1ad)", async () => {
		const prisma = await pl.prisma();
		const parent = await createThread("aside-parent-thread");
		const side = await createThread("aside-side-thread", "completed", {
			parentId: parent,
			role: "side question",
		});
		const tree = pl.resolve<ThreadTreeService>(ThreadTreeService)!;

		expect(await feedIds("aside-")).toEqual([parent]);
		expect((await tree.links(parent))?.started.map((l) => [l.id, l.via])).toEqual([[side, "side"]]);
		expect((await tree.links(side))?.startedBy).toMatchObject({ id: parent, via: "side" });

		const menu = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		expect(await menu.keep(side)).toEqual({ id: side });
		const kept = await prisma.investigation.findUnique({ where: { id: side } });
		expect(kept?.role).toBe("fork");
		expect((await feedIds("aside-")).sort()).toEqual([parent, side].sort());
		// The Started section lists every child, a kept side question as a fork (#1176 D16).
		expect((await tree.links(parent))?.started.map((l) => [l.id, l.via])).toEqual([[side, "fork"]]);
	});

	it("refuses Keep as thread on a thread that is not a side question", async () => {
		const plain = await createThread("aside-plain-thread");
		const menu = pl.resolve<ThreadMenuService>(ThreadMenuService)!;
		await expect(menu.keep(plain)).rejects.toMatchObject({
			code: "NOT_FOUND",
			message: "No side question with that id",
		});
	});
});

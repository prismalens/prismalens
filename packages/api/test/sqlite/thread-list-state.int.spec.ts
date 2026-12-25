// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_SETTLE_AFTER_DAYS,
	type ThreadFeed,
	ThreadFeedQuerySchema,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setAgentTitle } from "../../src/modules/threads/thread-titles.js";
import { ScenarioApp } from "../scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 6_000 }); // slowest test 1778 ms; 3x, rounded up to the second, at least 5 s (#1154)

// Not a lifecycle scenario: these pin SQL behaviour (quiet days, the 501-row cap) on real
// SQLite, which needs rows at exact past times that no product path writes (#1020).
const pl = new ScenarioApp();
const DAY_MS = 86_400_000;

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

async function thread(title: string, endedAt: Date): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title,
			lastTurnOutcome: "answered",
			createdAt: endedAt,
			startedAt: endedAt,
			completedAt: endedAt,
		},
	});
	return row.id;
}

async function rowOf(id: string) {
	const feed = await pl.api<ThreadFeed>("/threads/feed?limit=100");
	return feed.units.flatMap((u) => u.threads).find((t) => t.id === id);
}

const search = async (q: string) =>
	(
		await pl.api<ThreadFeed>(
			`/threads/feed?limit=100&search=${encodeURIComponent(q)}`,
		)
	).units.flatMap((u) => u.threads.map((t) => t.title));

describe("Thread list state on SQLite (#1020)", () => {
	it("Given an unseen answer, When it is settled and then undone, Then it is back as an unread Done thread, recent or old", async () => {
		for (const endedAt of [
			new Date(Date.now() - 60_000),
			new Date(Date.now() - 10 * DAY_MS),
		]) {
			const id = await thread(`Unseen ${endedAt.getTime()}`, endedAt);
			// A finished answer is Done, not needs-you, even unread (#1101 category 2).
			expect(await rowOf(id)).toMatchObject({
				section: "active",
				unseen: true,
				state: { status: "done" },
			});

			await pl.api(`/threads/${id}/settle`, {
				method: "POST",
				body: { settled: true },
			});
			expect(await rowOf(id)).toMatchObject({
				section: "settled",
				unseen: false,
			});

			await pl.api(`/threads/${id}/settle`, {
				method: "POST",
				body: { settled: false },
			});
			expect(await rowOf(id)).toMatchObject({
				section: "active",
				unseen: true,
				state: { status: "done" },
			});
		}
	});

	it("Given an old thread, When it is visited, settled and undone, Then its updatedAt and feed place stay put", async () => {
		const id = await thread("Old read state", new Date(Date.now() - 5 * DAY_MS));
		const prisma = await pl.prisma();
		const before = (await prisma.investigation.findUniqueOrThrow({ where: { id } }))
			.updatedAt;
		await pl.api(`/threads/${id}/visit`, { method: "POST", body: {} });
		await pl.api(`/threads/${id}/settle`, {
			method: "POST",
			body: { settled: true },
		});
		await pl.api(`/threads/${id}/settle`, {
			method: "POST",
			body: { settled: false },
		});
		const after = await prisma.investigation.findUniqueOrThrow({ where: { id } });
		expect(after.lastVisitedAt).not.toBeNull();
		expect(after.updatedAt.getTime()).toBe(before.getTime());
	});

	it.each([
		{ by: "quiet days", settle: false },
		{ by: "the person", settle: true },
	])("Given a read thread older than the quiet days, settled by $by, When it is reopened, Then it is active in its old place and its quiet days start again", async ({
		by,
		settle,
	}) => {
		const endedAt = new Date(Date.now() - (DEFAULT_SETTLE_AFTER_DAYS + 3) * DAY_MS);
		const id = await thread(`Reopened after ${by}`, endedAt);
		// Never opened, so quiet days leave the older one in the list.
		const newer = await thread(`Newer than ${by}`, new Date(endedAt.getTime() + DAY_MS));
		const older = await thread(`Older than ${by}`, new Date(endedAt.getTime() - DAY_MS));
		const order = async () =>
			(await pl.api<ThreadFeed>("/threads/feed?limit=100")).units
				.flatMap((u) => u.threads.map((t) => t.id))
				.filter((t) => [newer, id, older].includes(t));
		expect(await order()).toEqual([newer, id, older]);
		await pl.api(`/threads/${id}/visit`, { method: "POST", body: {} });
		if (settle)
			await pl.api(`/threads/${id}/settle`, {
				method: "POST",
				body: { settled: true },
			});
		expect(await rowOf(id)).toMatchObject({ section: "settled" });

		const before = Date.now();
		await pl.api(`/threads/${id}/settle`, {
			method: "POST",
			body: { settled: false },
		});
		const after = Date.now();
		expect(await rowOf(id)).toMatchObject({
			section: "active",
			lastActivityAt: endedAt.toISOString(),
		});
		expect(await order()).toEqual([newer, id, older]);

		// Imported once booted: it reads the config, which the scenario sets first.
		const { ThreadsService } = await import(
			"../../src/modules/threads/threads.service.js"
		);
		const threads = pl.resolve<InstanceType<typeof ThreadsService>>(ThreadsService)!;
		const sectionAt = async (at: number) =>
			(
				await threads.feed(
					ThreadFeedQuerySchema.parse({ limit: 100 }),
					new Date(at),
				)
			).units
				.flatMap((u) => u.threads)
				.find((t) => t.id === id)?.section;
		const quiet = DEFAULT_SETTLE_AFTER_DAYS * DAY_MS;
		expect(await sectionAt(before + quiet - 1)).toBe("active");
		expect(await sectionAt(after + quiet)).toBe("settled");
	});

	it("Given titles without wildcards, When the search is % or _, Then nothing matches, and a literal one still does", async () => {
		const now = new Date();
		await thread("plain alpha", now);
		await thread("plain beta", now);
		await thread("cut 100% of retries", now);
		await thread("rename snake_case keys", now);

		expect(await search("%")).toEqual(["cut 100% of retries"]);
		expect(await search("_")).toEqual(["rename snake_case keys"]);
		expect(await search("100%")).toEqual(["cut 100% of retries"]);
		expect(await search("e_c")).toEqual(["rename snake_case keys"]);
		expect(await search("pl%n")).toEqual([]);
	});

	it("Given an agent title, When the user renames, Then later agent titles leave the user's name", async () => {
		const id = await thread("first message text", new Date());
		const prisma = await pl.prisma();
		expect(await setAgentTitle(prisma, id, "Checkout pool too small")).toEqual({
			title: "Checkout pool too small",
			kept: false,
		});
		const renamed = await pl.api<{ title: string }>(`/threads/${id}/title`, {
			method: "POST",
			body: { title: "<b>Pool</b> sizing\u202e" },
		});
		expect(renamed.title).toBe("<b>Pool</b> sizing");
		const [late, sameTime] = await Promise.all([
			setAgentTitle(prisma, id, "Cart leak after deploy"),
			setAgentTitle(prisma, id, "Another agent guess here"),
		]);
		expect(late).toEqual({ title: "<b>Pool</b> sizing", kept: true });
		expect(sameTime.kept).toBe(true);
		expect(await rowOf(id)).toMatchObject({
			title: "<b>Pool</b> sizing",
			titleSetBy: "user",
		});
	});

	it("Given 501 newer threads, When the search is %, Then the older literal match still shows", async () => {
		const prisma = await pl.prisma();
		const old = new Date(Date.now() - 2 * DAY_MS);
		const id = await thread("raise the cap to 80% now", old);
		await prisma.investigation.update({ where: { id }, data: { updatedAt: old } });
		const now = Date.now();
		await prisma.investigation.createMany({
			data: Array.from({ length: 501 }, (_, i) => ({
				kind: "chat",
				status: "completed",
				title: `newer thread at 80 ${i}`,
				createdAt: new Date(now - i * 1000),
				updatedAt: new Date(now - i * 1000),
			})),
		});
		expect(await search("80%")).toEqual(["raise the cap to 80% now"]);
	});

	it("Given pinned threads older than every page, and one older than the newest 500, When two pages are read, Then the first page holds each pinned one, and one pinned between two pages leaves no thread out", async () => {
		const prisma = await pl.prisma();
		await prisma.investigation.updateMany({ data: { pinnedAt: null } });
		const now = Date.now();
		const pinnedAt = new Date(now);
		const quiet = async (title: string, at: Date) => {
			const id = await thread(title, at);
			await prisma.investigation.update({
				where: { id },
				data: { lastVisitedAt: at, updatedAt: at, autoSettle: "never", pinnedAt },
			});
			return id;
		};
		// The 501 rows above are newer than the last one; 60 more put the first past a page.
		const near = await quiet("Pinned past the page", new Date(now - 60_000));
		const far = await quiet("Pinned past the cap", new Date(now - 9 * DAY_MS));
		await prisma.investigation.createMany({
			data: Array.from({ length: 60 }, (_, i) => ({
				kind: "chat",
				status: "completed",
				title: `Fresh ${i}`,
				createdAt: new Date(now + i),
				updatedAt: new Date(now + i),
			})),
		});

		const read = async (query: string) => {
			const feed = await pl.api<ThreadFeed>(`/threads/feed?${query}`);
			return {
				ids: feed.units.flatMap((u) => u.threads.map((t) => t.id)),
				next: feed.nextCursor,
			};
		};
		const newest = (await read("limit=100")).ids.filter(
			(id) => id !== near && id !== far,
		);
		const page = await read("cursor=0");
		expect(page.ids).toEqual([...newest.slice(0, 40), near, far]);
		// The first of the next page is pinned while the reader is still on this one.
		await pl.api(`/threads/${newest[40]}/pin`, {
			method: "POST",
			body: { on: true },
		});
		expect((await read(`cursor=${page.next}&limit=60`)).ids).toEqual(
			newest.slice(40),
		);
	});

	it("Given a thread older than the newest 500, When the feed is asked for it by id, Then its row alone comes back", async () => {
		const prisma = await pl.prisma();
		const old = new Date(Date.now() - 2 * DAY_MS);
		const id = await thread("Open, far down", old);
		await prisma.investigation.update({ where: { id }, data: { updatedAt: old } });
		const feed = await pl.api<ThreadFeed>(`/threads/feed?id=${id}`);
		expect(feed.units.flatMap((u) => u.threads.map((t) => t.title))).toEqual([
			"Open, far down",
		]);
		expect(feed.nextCursor).toBeNull();
	});

	it("Given two threads that match a search with a _, When the feed is asked for one by id too, Then only that one comes back", async () => {
		const now = new Date();
		const id = await thread("read foo_bar one", now);
		await thread("read foo_bar two", now);
		const feed = await pl.api<ThreadFeed>(
			`/threads/feed?id=${id}&search=foo_bar`,
		);
		expect(feed.units.flatMap((u) => u.threads.map((t) => t.title))).toEqual([
			"read foo_bar one",
		]);
	});
});

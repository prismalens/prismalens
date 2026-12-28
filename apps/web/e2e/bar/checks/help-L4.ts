// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import type { Ctx, Result } from "../bar";

/** Shared helpers for bar check categories 8, 9, 10 (#1101). */

export function getThreadRowWrap(page: Page, threadId: string): Locator {
	return page
		.locator('[data-testid="thread-row-wrap"]')
		.filter({ has: page.locator(`[data-id="${threadId}"]`) });
}

export async function createChatThread(
	page: Page,
	text: string,
	accessLevel?: "supervised",
): Promise<string> {
	const res = await page.request.post("/api/threads", {
		data: { text, subject: { kind: "none" }, accessLevel },
	});
	if (!res.ok()) {
		throw new Error(
			`createChatThread failed: ${res.status()} ${await res.text()}`,
		);
	}
	const json = (await res.json()) as { threadId: string };
	return json.threadId;
}

export async function waitForAsk(
	page: Page,
	threadId: string,
	timeoutMs = 15_000,
) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const res = await page.request.get("/api/threads/asks");
		if (res.ok()) {
			const json = (await res.json()) as {
				asks: Array<{
					ask: { threadId: string; askId: string; title: string };
				}>;
			};
			const found = json.asks.find((a) => a.ask.threadId === threadId);
			if (found) return found;
		}
		await page.waitForTimeout(500);
	}
	throw new Error(
		`waitForAsk timed out after ${timeoutMs} ms for thread ${threadId}`,
	);
}

/** Stops each thread's run, so a check leaves no live turn holding one of the host's run slots. */
export async function cancelThreads(page: Page, ids: string[]): Promise<void> {
	for (const id of ids)
		await page.request
			.post(`/api${threadPath(id)}/cancel`, { data: {} })
			.catch(() => undefined);
}

/** A check that stops every thread it started, so none keeps one of the host's run slots. */
export const tracked =
	(run: (ctx: Ctx, made: string[]) => Promise<Result>) =>
	async (ctx: Ctx): Promise<Result> => {
		const made: string[] = [];
		try {
			return await run(ctx, made);
		} finally {
			await cancelThreads(ctx.page, made);
		}
	};

/** Resting the pointer on a waiting row opens its ask card beside it, once the row has its ask. */
export async function openAskCard(page: Page, wrap: Locator): Promise<Locator> {
	const card = page.getByTestId("row-ask-card");
	await expect(async () => {
		await page.mouse.move(1000, 700);
		await wrap.hover();
		await expect(card).toBeVisible({ timeout: 2_000 });
	}).toPass({ timeout: 30_000 });
	return card;
}

/** How many threads need you, as the server counts them; what the screen says is held to it. */
export async function needsCount(page: Page): Promise<number> {
	const res = await page.request.get("/api/threads/feed?cursor=0");
	const { counts } = (await res.json()) as {
		counts: { needsThreads: number };
	};
	return counts.needsThreads;
}

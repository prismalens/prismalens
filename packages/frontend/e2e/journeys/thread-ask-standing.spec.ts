// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { cancelThreads, waitForAsk } from "../bar/checks/help-L4";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/**
 * A chat thread (`POST /api/threads`, shown at /threads/:id) waits on the fake agent's
 * permission ask: the composer's Always allow answers it, and the sidebar row's title
 * opens the thread while its Answer button and Space open the ask card.
 */

const made: string[] = [];

/** A no-subject chat thread at supervised, so the fake agent's ask stands for the person. */
async function askingThread(page: Page, text: string): Promise<string> {
	const res = await page.request.post("/api/threads", {
		data: {
			text: `${text} fake-session:ask`,
			subject: { kind: "none" },
			accessLevel: "supervised",
		},
	});
	expect(res.status(), await res.text()).toBe(200);
	const { investigationId: id } = (await res.json()) as {
		investigationId: string;
	};
	made.push(id);
	await waitForAsk(page, id, 30_000);
	return id;
}

test.describe("a thread's own run waiting on a permission ask", () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
	});
	test.afterEach(async ({ page }) => {
		await cancelThreads(page, made.splice(0));
	});

	test("Always allow in the composer ask answers it approved with a typed always scope and closes the ask", async ({
		page,
		unique,
	}) => {
		const threadId = await askingThread(page, unique("Write the probe file"));
		await visit(page, `/threads/${threadId}`);
		const dock = page.getByTestId("ask-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("ask-dock-always")).toHaveText(
			"Always allow",
		);

		const answered = page.waitForResponse(
			(r) =>
				r.request().method() === "POST" &&
				new URL(r.url()).pathname.startsWith(
					`/api${threadPath(threadId)}/asks/`,
				),
		);
		await page.getByTestId("ask-dock-always").click();
		const response = await answered;
		expect(response.request().postDataJSON()).toMatchObject({
			answer: { kind: "permission", decision: "approve", scope: "always" },
		});
		expect({ status: response.status(), body: await response.json() }).toEqual({
			status: 200,
			body: { outcome: "approved" },
		});
		await expect(dock).toBeHidden({ timeout: 10_000 });
	});

	test("the sidebar title opens a waiting chat on click or Enter and releases the row's answer shortcuts", async ({
		page,
		unique,
	}) => {
		const title = unique("Rotate the staging key");
		const threadId = await askingThread(page, title);
		const originalAsk = await waitForAsk(page, threadId);
		await visit(page, "/new");
		const wrap = page
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${threadId}"]`) });
		const row = wrap.getByTestId("thread-row");
		await expect(wrap.getByTestId("row-answer")).toBeAttached({
			timeout: 30_000,
		});

		await row.getByTestId("row-title").click();
		await expect(page).toHaveURL(new RegExp(`/threads/${threadId}$`));
		await expect(page.getByTestId("transcript")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("ask-dock")).toBeVisible();
		await expect(page.getByTestId("row-ask-card")).toHaveCount(0);
		await expect(row).not.toBeFocused();
		await page.keyboard.press("n");
		const pending = await waitForAsk(page, threadId);
		expect(pending.ask.askId).toBe(originalAsk.ask.askId);

		await wrap.hover();
		await wrap.getByTestId("row-answer").click();
		await expect(page.getByTestId("row-ask-card")).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/threads/${threadId}$`));
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("row-ask-card")).toHaveCount(0);

		await row.focus();
		await page.keyboard.press("Space");
		await expect(page.getByTestId("row-ask-card")).toBeVisible();

		await visit(page, "/new");
		await row.focus();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/threads/${threadId}$`));
		await expect(page.getByTestId("ask-dock")).toBeVisible();
		await expect(row).not.toBeFocused();
	});

	test("a local Stop does not attribute the sidebar ask to another device while it refreshes", async ({
		page,
		unique,
	}) => {
		const threadId = await askingThread(page, unique("Stop a pending edit"));
		await visit(page, `/threads/${threadId}`);
		const row = page
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${threadId}"]`) });
		await expect(row.getByTestId("row-answer")).toBeAttached();
		await expect(page.getByTestId("ask-dock")).toBeVisible();
		let withheldEndedAsk = false;
		await page.route("**/api/threads/asks", async (route) => {
			const response = await route.fetch();
			const { asks } = (await response.json()) as {
				asks: { ask: { threadId: string }; ended: boolean }[];
			};
			if (
				asks.some((entry) => entry.ask.threadId === threadId && entry.ended)
			) {
				withheldEndedAsk = true;
				await route.fulfill({
					response,
					json: {
						asks: asks.filter((entry) => entry.ask.threadId !== threadId),
					},
				});
				return;
			}
			await route.fulfill({ response });
		});
		const elsewhere = await page.evaluateHandle((id) => {
			const mentions: string[] = [];
			const observer = new MutationObserver(() => {
				for (const note of document.querySelectorAll(
					'[data-testid="row-ask-elsewhere"]',
				)) {
					const wrap = note.closest('[data-testid="thread-row-wrap"]');
					if (wrap?.querySelector(`[data-id="${id}"]`))
						mentions.push(note.textContent ?? "");
				}
			});
			observer.observe(document.body, { childList: true, subtree: true });
			return { observer, mentions };
		}, threadId);
		const response = page.waitForResponse(
			(r) =>
				r.request().method() === "POST" &&
				new URL(r.url()).pathname === `/api${threadPath(threadId)}/cancel`,
		);
		await page.getByTestId("composer-stop").click();
		const stopped = await response;
		expect(stopped.status(), await stopped.text()).toBe(200);
		await expect(page.getByTestId("ask-dock")).toHaveCount(0);
		await expect.poll(() => withheldEndedAsk).toBe(true);
		await expect(row.getByTestId("row-answer")).toHaveCount(0);
		const notes = await elsewhere.evaluate(({ observer, mentions }) => {
			observer.disconnect();
			return [...new Set(mentions)];
		});
		expect(notes).toEqual([]);
	});
});

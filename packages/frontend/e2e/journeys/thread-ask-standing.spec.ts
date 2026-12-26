// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { cancelThreads, waitForAsk } from "../bar/checks/help-L4";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { fixtureRepo } from "./fresh-workspace";

/**
 * A chat thread (`POST /api/threads`, shown at /threads/:id) waits on the fake agent's
 * permission ask: the composer's Always allow answers it, and the sidebar row opens the
 * thread on a click while resting the pointer on it, or Space, opens the ask card.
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
		const line = page.getByTestId("always-line");
		await expect(line).toHaveText(
			"Always allowed in this thread: Edits to pl-ask-probe.txt",
		);
		const askId = new URL(response.url()).pathname.split("/").at(-1);
		const listed = await page.request.get("/api/allowances");
		const held = (
			(await listed.json()) as { id: string; askId?: string }[]
		).find((a) => a.askId === askId);

		const removed = page.waitForResponse(
			(r) =>
				r.request().method() === "DELETE" &&
				new URL(r.url()).pathname.startsWith("/api/allowances/"),
		);
		await line.hover();
		await page.getByTestId("always-line-undo").click();
		const gone = await removed;
		expect({
			status: gone.status(),
			path: new URL(gone.url()).pathname,
		}).toEqual({ status: 200, path: `/api/allowances/${held?.id}` });
		await expect(line).toHaveCount(0);
		await expect(page.getByText("You approved").first()).toBeVisible();
	});

	test("Always allow in every project lets the same command run unasked in a second project", async ({
		page,
		unique,
		release,
	}) => {
		/** A thread of a project of its own, whose agent asks for the tests once released. */
		const testing = async (name: string) => {
			const added = await page.request.post("/api/repositories/source", {
				data: { source: fixtureRepo(name) },
			});
			expect(added.ok(), await added.text()).toBe(true);
			const { id: repositoryId } = (await added.json()) as { id: string };
			const title = unique(name);
			const res = await page.request.post("/api/threads", {
				data: {
					text: `${title} fake-session:ask-held`,
					subject: { kind: "project", repositoryId },
					accessLevel: "supervised",
				},
			});
			expect(res.status(), await res.text()).toBe(200);
			const { investigationId: id } = (await res.json()) as {
				investigationId: string;
			};
			made.push(id);
			await visit(page, `/threads/${id}`);
			release(title);
			return id;
		};
		try {
			const first = await testing("always-first");
			const answered = page.waitForResponse(
				(r) =>
					r.request().method() === "POST" &&
					new URL(r.url()).pathname.startsWith(
						`/api${threadPath(first)}/asks/`,
					),
			);
			await page.getByTestId("ask-dock-always").click();
			expect((await answered).status()).toBe(200);

			await visit(page, "/settings?tab=permissions");
			const place = page.getByTestId("permissions-always-place-select");
			await place.click();
			const widened = page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" &&
					new URL(r.url()).pathname.startsWith("/api/allowances/"),
			);
			await page.getByRole("option", { name: "Every project" }).click();
			expect((await widened).request().postDataJSON()).toEqual({
				everywhere: true,
			});
			await expect(place).toHaveText("Every project");

			const second = await testing("always-second");
			await expect(page.getByText("The cart tests ran.")).toBeVisible({
				timeout: 30_000,
			});
			await expect(page.getByTestId("ask-dock")).toHaveCount(0);
			const events = await page.request.get(
				`/api${threadPath(second)}/events?limit=200`,
			);
			expect(await events.text()).not.toContain('"permission_ask"');
		} finally {
			// Held everywhere, it would answer the next scenario's asks.
			const listed = await page.request.get("/api/allowances");
			for (const a of (await listed.json()) as { id: string }[])
				await page.request.delete(`/api/allowances/${a.id}`);
		}
	});

	test("a waiting row opens its ask card under the pointer or on Space and its thread on click or Enter, where the ask is in the message box alone", async ({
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
		const card = page.getByTestId("row-ask-card");
		// The row names its answer keys once its ask has loaded.
		const loaded = () =>
			expect(row).toHaveAttribute("aria-keyshortcuts", "Y N Space", {
				timeout: 30_000,
			});
		await loaded();

		await wrap.hover();
		await expect(card).toBeVisible();
		await expect(page).toHaveURL(/\/new(\?|$)/);
		await row.press("Escape");
		await expect(card).toHaveCount(0);

		await row.press("Space");
		await expect(card).toBeVisible();
		await row.press("Escape");
		await expect(card).toHaveCount(0);

		await row.click();
		await expect(page).toHaveURL(new RegExp(`/threads/${threadId}$`));
		await expect(page.getByTestId("transcript")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("ask-dock")).toBeVisible();
		await expect(card).toHaveCount(0);
		await expect(wrap.getByTestId("row-ask-answered")).toHaveCount(0);
		await expect(row).not.toBeFocused();
		await page.keyboard.press("n");
		const pending = await waitForAsk(page, threadId);
		expect(pending.ask.askId).toBe(originalAsk.ask.askId);

		await visit(page, "/new");
		await loaded();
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
		await expect(row.getByTestId("thread-row")).toHaveAttribute(
			"data-state",
			"approval",
		);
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
					'[data-testid="row-ask-answered"]',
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
		await expect(row.getByTestId("thread-row")).not.toHaveAttribute(
			"data-state",
			"approval",
		);
		const notes = await elsewhere.evaluate(({ observer, mentions }) => {
			observer.disconnect();
			return [...new Set(mentions)];
		});
		expect(notes).toEqual([]);
	});
});

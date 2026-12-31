// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

/** The app's notices on the real stack: reached, used and closed by keyboard, and opened by a click. */
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";

test.use({ actionTimeout: 15_000 });

const finished = async (page: Page, text: string) => {
	const id = await startChat(page, text);
	await waitForRun(page, id, (r) => r.status === "completed", "the chat");
	return id;
};

/** Whether the thread list holds it: an archived thread leaves the list. */
const listed = async (page: Page, id: string) => {
	const res = await page.request.get("/api/threads/feed");
	expect(res.status()).toBe(200);
	return (await res.text()).includes(id);
};

async function archive(page: Page) {
	await page
		.getByTestId("thread-page")
		.locator("header")
		.getByTestId("thread-menu")
		.click();
	await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
	const undo = page.getByTestId("archive-undo");
	await expect(undo).toBeVisible();
	return undo;
}

/** Tab from the notices until `target` has focus: each library puts its own stops before it. */
async function tabTo(page: Page, target: ReturnType<Page["getByTestId"]>) {
	for (let i = 0; i < 4; i++) {
		if (await target.evaluate((el) => el === document.activeElement)) break;
		await page.keyboard.press("Tab");
	}
	await expect(target).toBeFocused();
}

test("F8 reaches the archive notice, and Enter on its Undo brings the thread back and closes it", async ({
	page,
	unique,
}) => {
	const id = await finished(page, unique("Archive by key"));
	await visit(page, threadPath(id));
	expect(await listed(page, id)).toBe(true);
	const undo = await archive(page);
	await expect.poll(() => listed(page, id)).toBe(false);
	await page.keyboard.press("F8");
	await tabTo(page, undo);
	await page.keyboard.press("Enter");
	await expect(undo).toHaveCount(0);
	await expect.poll(() => listed(page, id)).toBe(true);
});

test("Escape closes the archive notice and leaves the thread archived", async ({
	page,
	unique,
}) => {
	const id = await finished(page, unique("Archive and dismiss"));
	await visit(page, threadPath(id));
	expect(await listed(page, id)).toBe(true);
	const undo = await archive(page);
	await expect.poll(() => listed(page, id)).toBe(false);
	await page.keyboard.press("F8");
	await page.keyboard.press("Escape");
	await expect(undo).toHaveCount(0);
	expect(await listed(page, id)).toBe(false);
});

test("another thread's ask shows a notice where threads always notify, and a click on it opens that thread", async ({
	page,
	unique,
}) => {
	const kept = await (await page.request.get("/api/attention/prefs")).json();
	const put = (prefs: object) =>
		page.request.put("/api/attention/prefs", { data: prefs });
	const reading = await finished(page, unique("The one I read"));
	expect(
		(
			await put({
				...kept,
				mode: "notifications",
				groups: {
					...kept.groups,
					threads: "always",
					pullRequests: "background",
					projects: "background",
					app: "always",
				},
			})
		).status(),
	).toBe(200);
	try {
		// A reset treats existing asks as history. Wait for the live poll on this thread.
		const live = page.waitForResponse(
			(response) => {
				if (
					new URL(response.url()).pathname !== "/api/attention/delivery" ||
					!response.ok()
				)
					return false;
				const poll = response.request().postDataJSON();
				return (
					poll?.focused && poll.viewing === reading && poll.reset === false
				);
			},
			{ timeout: 45_000 },
		);
		await visit(page, threadPath(reading));
		await live;
		const asking = await startChat(
			page,
			`${unique("The one that asks")} fake-session:ask`,
			undefined,
			"supervised",
		);
		const notice = page.getByTestId("attention-toast");
		await expect(notice).toHaveCount(1, { timeout: 30_000 });
		await notice.getByRole("button").first().click();
		await expect(page).toHaveURL(new RegExp(`${asking}$`));
		await expect(notice).toHaveCount(0);
	} finally {
		await put(kept);
	}
});

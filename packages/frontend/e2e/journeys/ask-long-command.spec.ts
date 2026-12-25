// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

/** Both buttons whole on screen, with nothing over them. */
async function inReach(...buttons: Locator[]) {
	for (const b of buttons) {
		await expect(b).toBeInViewport({ ratio: 1 });
		await b.click({ trial: true });
		await expect(b).toBeInViewport({ ratio: 1 });
	}
}

const WIDE = { viewport: { width: 1280, height: 800 } };
// Under a finger a row shows no pin over the mark that opens its card.
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true };

test.describe(() => {
	test.use(PHONE);
	test("on a phone, a long command and a long title leave Approve and Decline on screen, in the thread and in the row's sheet", async ({
		page,
		unique,
	}) => {
		const title = unique("Migrate");
		const res = await page.request.post("/api/threads", {
			data: {
				text: `${title} fake-session:ask-long-command`,
				subject: { kind: "none" },
				accessLevel: "supervised",
			},
		});
		expect(res.status(), await res.text()).toBe(200);
		const { investigationId: id } = (await res.json()) as {
			investigationId: string;
		};
		await visit(page, threadPath(id));

		const check = async (card: Locator, approve: string, decline: string) => {
			const buttons = [card.getByTestId(approve), card.getByTestId(decline)];
			const fold = card.getByTestId("ask-fold");
			await expect(fold).toHaveCount(1);
			await inReach(...buttons);
			await fold.getByRole("button", { name: "Show all" }).tap();
			await inReach(...buttons);
			// The command's last line stands on the card itself.
			const last = card.getByText("--step 20", { exact: false });
			await last.evaluate((el) => el.scrollIntoView({ block: "center" }));
			await expect(last).toBeInViewport();
			await inReach(...buttons);
		};
		const dock = page.getByTestId("ask-dock");
		await expect(dock).toContainText("--step 20");
		await check(dock, "ask-dock-allow", "ask-dock-deny");

		await visit(page, "/new");
		const row = page
			.getByTestId("phone-menu")
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${id}"]`) });
		if (!(await row.isVisible())) await page.getByTestId("strip-menu").tap();
		await row.getByTestId("thread-row").tap();
		const sheet = page.getByTestId("row-ask-card");
		await expect(sheet).toContainText("--step 20");
		await check(sheet, "row-ask-approve", "row-ask-decline");

		await sheet.getByTestId("row-ask-approve").tap();
		await waitForRun(
			page,
			id,
			(r) => r.status === "completed",
			"the turn to finish",
		);
	});
});

/** Turns the wheel over the whole command until its last line is on screen. */
async function readToEnd(page: Page) {
	const pane = page.getByTestId("command-pane");
	await expect(pane).toBeVisible();
	const last = pane
		.getByText("--step 1090", { exact: false })
		.filter({ visible: true })
		.last();
	await pane.hover();
	await expect(async () => {
		await page.mouse.wheel(0, 100_000);
		await expect(last).toBeInViewport({ timeout: 500 });
	}).toPass({ timeout: 10_000 });
}

for (const [where, use] of [
	["a wide screen", WIDE],
	["a phone", PHONE],
] as const)
	test.describe(() => {
		test.use(use);
		test(`a command of 75,000 characters opens whole from its card and is read to its last line on ${where}, from the thread and from beside its row`, async ({
			page,
			unique,
		}) => {
			const res = await page.request.post("/api/threads", {
				data: {
					text: `${unique("Migrate all")} fake-session:ask-huge-command`,
					subject: { kind: "none" },
					accessLevel: "supervised",
				},
			});
			expect(res.status(), await res.text()).toBe(200);
			const { investigationId: id } = (await res.json()) as {
				investigationId: string;
			};
			const read = async (card: Locator, approve: string, decline: string) => {
				await inReach(card.getByTestId(approve), card.getByTestId(decline));
				await expect(card).toContainText("--step 1090");
				await card.getByTestId("ask-read-all").click();
				await expect(page).toHaveURL(new RegExp(`/threads/${id}\\?.*command=`));
				await readToEnd(page);
			};
			const dock = page.getByTestId("ask-dock");
			const row = page
				.getByTestId("thread-row-wrap")
				.filter({ has: page.locator(`[data-id="${id}"]`) });
			const beside = page.getByTestId("row-ask-card");

			await visit(page, threadPath(id));
			await read(dock, "ask-dock-allow", "ask-dock-deny");
			await visit(page, "/new");
			if (use === PHONE) {
				const listed = page.getByTestId("phone-menu").locator(row);
				if (!(await listed.isVisible()))
					await page.getByTestId("strip-menu").tap();
				await listed.getByTestId("thread-row").tap();
			} else {
				// The editor takes the focus as it loads, which closes an open card.
				await expect(
					page.locator('.ProseMirror[contenteditable="true"]'),
				).toBeFocused();
				await row.hover();
			}
			await read(beside, "row-ask-approve", "row-ask-decline");
			await visit(page, threadPath(id));
			await dock.getByTestId("ask-dock-allow").click();
			await waitForRun(
				page,
				id,
				(r) => r.status === "completed",
				"the turn to finish",
			);
		});
	});

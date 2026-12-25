// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Locator } from "@playwright/test";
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

// A phone: its rows show no pin over the mark a finger presses.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("on a phone, a long command and a long title leave Approve and Decline on screen, folded and open, in the thread and in the row's sheet", async ({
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
		const folds = card.getByTestId("ask-fold");
		await expect(folds).toHaveCount(2);
		await inReach(...buttons);
		await folds.nth(0).getByRole("button", { name: "Show all" }).tap();
		await folds.nth(1).getByRole("button", { name: "Show all" }).tap();
		await inReach(...buttons);
		// Open, the last line of the command can be read.
		const last = folds.nth(1).getByText("--step 20", { exact: false });
		await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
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
	await row.getByTestId("row-why").tap();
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

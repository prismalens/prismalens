// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";

const waiting = (page: Page) => page.getByTestId("composer-queued");

async function send(page: Page, text: string) {
	const input = page.getByTestId("composer-input");
	await input.fill(text);
	const taken = page.waitForResponse(
		(r) => r.request().method() === "POST" && r.url().endsWith("/messages"),
	);
	await input.press("Enter");
	expect((await taken).status()).toBe(202);
	await expect(waiting(page).filter({ hasText: text })).toHaveCount(1);
}

test("messages sent to a working thread wait above the message box, once each, through a reload and a Stop", async ({
	page,
	unique,
}) => {
	const [first, second, third] = [
		unique("First"),
		unique("Second"),
		unique("Third"),
	];
	const id = await startChat(
		page,
		`${first} fake-session:queue-held`,
		"opencode",
	);
	await waitForRun(page, id, (r) => r.status === "running", "the first turn");
	await visit(page, threadPath(id));

	await send(page, second);
	await send(page, third);
	await expect(waiting(page)).toHaveText([second, third]);
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(0);

	await page.reload();
	await expect(waiting(page)).toHaveText([second, third]);

	await waiting(page)
		.filter({ hasText: second })
		.getByRole("button", { name: "Withdraw" })
		.click();
	await expect(waiting(page)).toHaveText([third]);

	await page.getByTestId("composer-stop").click();
	await waitForRun(page, id, (r) => r.status === "cancelled", "the Stop");
	await expect(waiting(page)).toHaveText([third]);
	await page.reload();
	await expect(waiting(page)).toHaveText([third]);
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(0);
});

test("a message another tab queued shows here, and goes into the conversation once its turn starts", async ({
	page,
	unique,
	release,
}) => {
	const [first, second] = [unique("First"), unique("Second")];
	const id = await startChat(
		page,
		`${first} fake-session:queue-held`,
		"opencode",
	);
	await waitForRun(page, id, (r) => r.status === "running", "the first turn");
	await visit(page, threadPath(id));
	await expect(page.getByTestId("composer-stop")).toBeEnabled();

	const sent = await page.request.post(`/api${threadPath(id)}/messages`, {
		data: { text: second, mode: "queue" },
	});
	expect(sent.ok(), await sent.text()).toBe(true);
	await expect(waiting(page)).toHaveText([second]);

	release(first);
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(1);
	await expect(waiting(page)).toHaveCount(0);
});

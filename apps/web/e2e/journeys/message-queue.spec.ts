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
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(waiting(page)).toHaveText([second, third]);
	await waiting(page)
		.filter({ hasText: second })
		.getByRole("button", { name: "Withdraw" })
		.click();
	await expect(waiting(page)).toHaveText([third]);

	await page.getByTestId("composer-stop").click();
	await waitForRun(page, id, (r) => r.status === "cancelled", "the Stop");
	await expect(waiting(page)).toHaveText([third]);
	await expect(page.getByTestId("waiting-list")).toContainText("On hold");
	await page.reload();
	await expect(waiting(page)).toHaveText([third]);
	await expect(page.getByTestId("waiting-list")).toContainText("On hold");
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(0);
});

for (const how of ["Send now", "a new message"] as const)
	test(`after a Stop, ${how} sends the waiting messages on`, async ({
		page,
		unique,
		release,
	}) => {
		const [first, second, third, fresh] = [
			unique("First"),
			unique("Second"),
			unique("Third"),
			unique("Fresh"),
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
		await page.getByTestId("composer-stop").click();
		await waitForRun(page, id, (r) => r.status === "cancelled", "the Stop");
		await expect(page.getByTestId("waiting-list")).toContainText("On hold");

		for (const text of [second, third, fresh]) release(text);
		if (how === "Send now")
			await waiting(page)
				.filter({ hasText: third })
				.getByRole("button", { name: how })
				.click();
		else {
			const input = page.getByTestId("composer-input");
			await input.fill(fresh);
			await input.press("Enter");
		}

		const said = page.getByTestId("transcript-operator");
		await expect(said).toContainText(
			how === "Send now"
				? [first, third, second]
				: [first, second, third, fresh],
		);
		await expect(waiting(page)).toHaveCount(0);
		await expect(page.getByTestId("waiting-list")).toHaveCount(0);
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

test("a queue that couldn't be read says so, and Retry brings the waiting messages back", async ({
	page,
	unique,
}) => {
	const [first, second] = [unique("First"), unique("Second")];
	const id = await startChat(
		page,
		`${first} fake-session:queue-held`,
		"opencode",
	);
	await waitForRun(page, id, (r) => r.status === "running", "the first turn");
	const sent = await page.request.post(`/api${threadPath(id)}/messages`, {
		data: { text: second, mode: "queue" },
	});
	expect(sent.ok(), await sent.text()).toBe(true);
	const line = (url: URL) => url.pathname === `/api${threadPath(id)}/line`;
	// The page also reads the queue again by itself, so reads fail until Retry is pressed.
	const pressed = () =>
		page.evaluate(() => document.documentElement.dataset.retried === "yes");
	await page.route(line, async (route) =>
		(await pressed()) ? route.continue() : route.abort(),
	);
	await visit(page, threadPath(id));
	const failed = page
		.getByRole("alert")
		.filter({ hasText: "Couldn't load the waiting messages" });
	await expect(failed).toBeVisible({ timeout: 30_000 });

	const retry = failed.getByRole("button", { name: "Retry" });
	await retry.evaluate((button) =>
		button.addEventListener("click", () => {
			document.documentElement.dataset.retried = "yes";
		}),
	);
	await retry.click();

	await expect(waiting(page)).toHaveText([second]);
	await expect(failed).toHaveCount(0);
});

test("waiting messages can be edited and reordered, and Send now stops the turn for one", async ({
	page,
	unique,
	release,
}) => {
	const [first, second, third, other] = [
		unique("First"),
		unique("Second"),
		unique("Third"),
		unique("Other"),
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
	const act = (text: string, name: string) =>
		waiting(page).filter({ hasText: text }).getByRole("button", { name });

	await act(third, "Move up").click();
	await expect(waiting(page)).toHaveText([third, second]);
	await act(third, "Move down").click();
	await expect(waiting(page)).toHaveText([second, third]);
	await act(third, "Move up").click();
	await expect(waiting(page)).toHaveText([third, second]);

	await act(second, "Edit").click();
	const field = page.getByRole("textbox", { name: "Waiting message" });
	await expect(field).toHaveValue(second);
	await field.fill(other);
	await page.getByRole("button", { name: "Save" }).click();
	await expect(waiting(page)).toHaveText([third, other]);
	await page.reload();
	await expect(waiting(page)).toHaveText([third, other]);

	release(other);
	await act(other, "Send now").click();
	const said = (text: string) =>
		page.getByTestId("transcript-operator").filter({ hasText: text });
	await expect(said(other)).toHaveCount(1);
	await expect(said(second)).toHaveCount(0);
	release(third);
	await expect(said(third)).toHaveCount(1);
	await expect(waiting(page)).toHaveCount(0);
});

test("a message sent while Claude Code works joins the turn under way, without stopping it", async ({
	page,
	unique,
	release,
	steering,
}) => {
	const [first, second] = [unique("First"), unique("Second")];
	steering();
	const id = await startChat(
		page,
		`${first} fake-session:queue-steer`,
		"claude-code",
	);
	await waitForRun(page, id, (r) => r.status === "running", "the first turn");
	await visit(page, threadPath(id));
	await send(page, second);
	const row = waiting(page).filter({ hasText: second });
	await expect(row.getByRole("button", { name: "Withdraw" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await expect(row.getByRole("button", { name: "Edit" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);

	release(first);
	await waitForRun(page, id, (r) => r.status === "completed", "the turn");
	await expect(waiting(page)).toHaveCount(0);
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(1);
	await expect(page.getByTestId("transcript")).toContainText("Done.");
	await page.reload();
	await expect(
		page.getByTestId("transcript-operator").filter({ hasText: second }),
	).toHaveCount(1);
});

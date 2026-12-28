// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";

type Now = { status: string; rootRequestId?: string | null };

test("a Stop pressed as the next message starts leaves that message running, with its own Stop", async ({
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
	const api = `/api${threadPath(id)}`;
	const read = async () => (await (await page.request.get(api)).json()) as Now;
	await waitForRun(page, id, (r) => r.status === "running", "the first turn");
	const { rootRequestId: before } = await read();
	expect(before).toEqual(expect.stringMatching(/./));
	const sent = await page.request.post(`${api}/messages`, {
		data: { text: second, mode: "queue" },
	});
	expect(sent.ok(), await sent.text()).toBe(true);
	// The page still draws the first message: its reads of the thread are held at that moment.
	const old = await read();
	let late = true;
	await page.route(
		(url) => url.pathname === api,
		(route) => (late ? route.fulfill({ json: old }) : route.fallback()),
	);
	await page.route(
		(url) => url.pathname === `${api}/cancel`,
		async (route) => {
			const response = await route.fetch();
			late = false;
			await route.fulfill({ response });
		},
	);
	await visit(page, threadPath(id));
	const stop = page.getByTestId("composer-stop");
	await expect(stop).toBeEnabled();

	release(first);
	await expect
		.poll(async () => {
			const now = await read();
			return [now.status, !!now.rootRequestId, now.rootRequestId === before];
		})
		.toEqual(["running", true, false]);
	const { rootRequestId: after } = await read();

	const answered = page.waitForResponse((r) =>
		r.url().endsWith(`${api}/cancel`),
	);
	await stop.click();
	const answer = await answered;
	expect(answer.request().postDataJSON()).toEqual({ rootRequestId: before });
	expect(answer.status()).toBe(409);

	await expect(stop).toBeEnabled();
	await expect(page.getByTestId("thread-state")).toContainText("Working");
	expect(await read()).toMatchObject({
		status: "running",
		rootRequestId: after,
	});

	const own = page.waitForResponse((r) => r.url().endsWith(`${api}/cancel`));
	await stop.click();
	const stopped = await own;
	expect(stopped.request().postDataJSON()).toEqual({ rootRequestId: after });
	expect(stopped.status()).toBe(200);
	await waitForRun(
		page,
		id,
		(r) => r.status === "cancelled",
		"the second message to stop",
	);
});

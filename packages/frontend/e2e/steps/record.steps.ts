// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Locator, type Page } from "@playwright/test";
import { designChat, waitForChat } from "../journeys/design-chat";
import { Given, Then, When } from "./fixtures";

/** The live thread, and where its page stood before the drop. */
const chats = new WeakMap<Page, { path: string; key: string; top: number }>();
async function box(l: Locator) {
	// boundingBox() does not wait: a report still rendering read as "not laid out".
	await expect(l).toBeVisible();
	const b = await l.boundingBox();
	if (!b) throw new Error("not laid out");
	return b;
}

async function installApiSwitch(page: Page) {
	await page.addInitScript(() => {
		const original = window.fetch.bind(window);
		const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
		let down = false;
		const w = window as unknown as { __api: { down(): void; up(): void } };
		w.__api = {
			down() {
				down = true;
				open.forEach((c) => {
					c.error(new TypeError("Failed to fetch"));
				});
				open.clear();
			},
			up() {
				down = false;
			},
		};
		window.fetch = async (input, init) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			if (down && url.includes("/api/")) throw new TypeError("Failed to fetch");
			const res = await original(input, init);
			// A call in flight when the API went down must not land after it: a stream that
			// connected then stayed live and the line never showed (#1154).
			if (down && url.includes("/api/")) {
				void res.body?.cancel();
				throw new TypeError("Failed to fetch");
			}
			if (!url.includes("/api/live/changes") || !res.body) return res;
			const reader = res.body.getReader();
			const body = new ReadableStream<Uint8Array>({
				start: (c) => {
					open.add(c);
				},
				pull: async (c) => {
					try {
						const { done, value } = await reader.read();
						if (done) c.close();
						else c.enqueue(value);
					} catch (e) {
						c.error(e);
					}
				},
				cancel: (r) => reader.cancel(r),
			});
			return new Response(body, { status: res.status, headers: res.headers });
		};
	});
}

Given(
	"the API stops answering while I am on a live thread",
	async ({ page, unique }) => {
		const key = unique("Reconnect");
		const path = await designChat(
			page,
			key + " fake-session:live hold on " + key,
			"running",
		);
		await installApiSwitch(page);
		// Every first read has answered: one that fails puts its own line on the page.
		const cited = page.waitForResponse((r) =>
			r.url().includes("/api/references/citations"),
		);
		await page.goto(path);
		await cited;
		await expect(page.getByTestId("thread-page")).toBeVisible();
		await expect(page.getByTestId("transcript")).toContainText(
			"worker/consumer.py",
		);
		const top = (await box(page.getByTestId("thread-page"))).y;
		chats.set(page, { path, key, top });
		await page.evaluate(() =>
			(window as unknown as { __api: { down(): void } }).__api.down(),
		);
	},
);

Then(
	"within 10 seconds a line at the top of the page reads {string}",
	async ({ page }, text: string) => {
		const [lead] = text.split("<time>");
		const line = page.getByTestId("reconnect-line");
		await expect(line).toBeVisible({ timeout: 15_000 });
		// The line also holds the phone's shorter reason, hidden at this width.
		await expect(
			line.getByText(
				new RegExp(
					`^${(lead ?? "").replace(/[.?]/g, "\\$&")}\\d\\d:\\d\\d\\.?$`,
				),
			),
		).toBeVisible();
		// Over the page, just under its header: nothing below it is pushed down.
		expect(Math.round((await box(line)).y)).toBe(52);
		expect((await box(page.getByTestId("thread-page"))).y).toBe(
			chats.get(page)?.top,
		);
	},
);

When("the API answers again", async ({ page, release }) => {
	// The run goes on while the page cannot hear it; what it says arrives on reconnect.
	const chat = chats.get(page);
	if (!chat) throw new Error("Missing live thread");
	release(chat.key);
	await waitForChat(page, chat.path, "completed");
	await page.evaluate(() =>
		(window as unknown as { __api: { up(): void } }).__api.up(),
	);
});

Then(
	"the line goes and the conversation shows what arrived meanwhile",
	async ({ page }) => {
		await expect(page.getByTestId("reconnect-line")).toBeHidden({
			timeout: 15_000,
		});
		await page.getByRole("button", { name: /^Worked/ }).click();
		await expect(page.getByTestId("transcript")).toContainText(
			"recent commits",
			{
				timeout: 15_000,
			},
		);
	},
);

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/** Selects `part` of the text inside `row`, as a drag over it would. */
async function select(row: Locator, part: string) {
	await row.evaluate((el, wanted) => {
		// A drag starts with a press outside the box, which takes focus from it.
		(document.activeElement as HTMLElement | null)?.blur();
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const at = n.textContent?.indexOf(wanted) ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(n, at);
			range.setEnd(n, at + wanted.length);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			return;
		}
		throw new Error(`no text "${wanted}" to select`);
	}, part);
}

/** The box's words without its chips. */
const words = (page: Page) =>
	page.getByTestId("composer-input").evaluate((box) =>
		Array.from(box.querySelectorAll("p"), (p) => {
			const line = p.cloneNode(true) as HTMLElement;
			for (const chip of line.querySelectorAll(".composer-chip")) chip.remove();
			return (line.textContent ?? "").replace(/\s+/g, " ").trim();
		})
			.join("\n")
			.trim(),
	);

test("Ask aside keeps what is in the message box and sends both quotes as one side question", async ({
	page,
	agents,
	unique,
}) => {
	const first = "checkout latency doubled";
	const second = "after the 14:00 deploy";
	const text = `${unique("Aside")} ${first} ${second}`;
	agents.install(["claude-agent-acp", "claude"], "claude");
	const started = await page.request.post("/api/threads", {
		data: { subject: { kind: "none" }, text, harness: "claude-code" },
	});
	expect(started.ok(), await started.text()).toBe(true);
	const { investigationId: id } = (await started.json()) as {
		investigationId: string;
	};
	await expect
		.poll(
			async () => {
				const res = await page.request.get(`/api${threadPath(id)}`);
				return ((await res.json()) as { status: string }).status;
			},
			{ timeout: 30_000 },
		)
		.toBe("completed");

	await visit(page, `/threads/${id}`);
	const message = page
		.getByTestId("transcript")
		.getByTestId("transcript-operator")
		.filter({ hasText: text });
	const box = page.getByTestId("composer-input");
	const quotes = box
		.getByTestId("composer-quote")
		.getByTestId("composer-chip-open");
	const askAside = page.getByTestId("quote-popover-aside");
	await expect(box).toBeVisible();

	await select(message, first);
	await askAside.click();
	await expect.poll(() => words(page)).toBe("/btw");
	await expect(quotes).toHaveText([first]);

	await box.press("End");
	await box.pressSequentially("why is it slow");
	await page.getByTestId("composer-file-input").setInputFiles({
		name: "latency.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("p99 4s"),
	});
	const files = box
		.getByTestId("composer-file")
		.getByTestId("composer-chip-open");
	await expect(files).toHaveText(["latency.txt"]);

	await select(message, second);
	await askAside.click();
	await expect(quotes).toHaveText([first, second]);
	await expect(files).toHaveText(["latency.txt"]);
	await expect.poll(() => words(page)).toBe("/btw why is it slow");

	const asked = page.waitForRequest(
		(r) =>
			r.method() === "POST" &&
			new URL(r.url()).pathname === `/api${threadPath(id)}/fork`,
	);
	await page.getByTestId("composer-send").click();
	const request = (await asked).postDataJSON() as {
		mode: string;
		text: string;
		quotes?: { text: string }[];
	};
	expect({
		mode: request.mode,
		text: request.text,
		quotes: request.quotes?.map((q) => q.text),
	}).toEqual({
		mode: "side",
		text: "why is it slow",
		quotes: [first, second],
	});
	await expect(files).toHaveText(["latency.txt"]);
	await expect(quotes).toHaveCount(0);
	await expect.poll(() => words(page)).toBe("");
	await expect(page.getByTestId("composer-hint")).toHaveText(
		"Your files are still here. A side question can't take files.",
	);
});

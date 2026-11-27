// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";

/**
 * Terminal glyphs (audit §4): the shell's bytes come from a fixture over the terminal's
 * own socket, so the real TerminalView decodes and draws them with no host shell. It
 * checks decoding and that box drawing, blocks and CJK sit on the cell grid.
 */

const FIXTURE = readFileSync(
	new URL("../fixtures/terminal-glyphs.txt", import.meta.url),
);
const EXPECTED = [
	"red green bold-blue plain",
	"┌──┬──┐",
	"│ab│cd│",
	"└──┴──┘",
	"▀▄█▌▐░▒▓",
	"中文テスト한국",
];

async function openWithFixture(page: Page) {
	await page.setViewportSize({ width: 1440, height: 900 });
	await hideQueryDevtools(page);
	await page.route(
		(url) => url.pathname === "/api/terminal/availability",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ available: true }),
			}),
	);
	// The host check refuses the suite's proxied browser, so the ticket is the host's answer too.
	await page.route(
		(url) => url.pathname === "/api/terminal/ticket",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					ticket: "fixture",
					expiresAt: new Date(Date.now() + 30_000).toISOString(),
				}),
			}),
	);
	await page.routeWebSocket(/\/api\/terminal\/socket/, (ws) => {
		ws.send(FIXTURE);
		ws.onMessage(() => {});
	});
	await page.goto("/settings");
	// The shell is prerendered: click until the hydrated button takes it, then wait for xterm.
	const open = page.getByTestId("header-terminal");
	await expect(async () => {
		if ((await open.getAttribute("aria-expanded")) !== "true")
			await open.click({ timeout: 2_000 });
		await expect(open).toHaveAttribute("aria-expanded", "true", {
			timeout: 1_000,
		});
	}).toPass({ timeout: 30_000 });
	await expect(page.locator(".xterm-rows")).toBeVisible({ timeout: 20_000 });
	await expect(page.locator(".xterm-rows > div").first()).toHaveText(
		EXPECTED[0] as string,
		{ timeout: 15_000 },
	);
}

/** Each character's left edge within its row, from the DOM renderer's text nodes. */
const charLefts = (page: Page, row: number) =>
	page.evaluate((row) => {
		const line = document.querySelectorAll(".xterm-rows > div")[row];
		if (!line) return null;
		const origin = line.getBoundingClientRect().left;
		const out: Array<{ ch: string; left: number; width: number }> = [];
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const text = n.textContent ?? "";
			for (const [i, ch] of Array.from(text).entries()) {
				if (ch === " " || ch === " ") continue;
				const offset = Array.from(text).slice(0, i).join("").length;
				const range = document.createRange();
				range.setStart(n, offset);
				range.setEnd(n, offset + ch.length);
				const r = range.getBoundingClientRect();
				out.push({ ch, left: r.left - origin, width: r.width });
			}
		}
		return out;
	}, row);

test.describe("terminal glyphs (audit §4)", () => {
	test("decodes the fixture's color, box drawing, blocks and CJK, and draws each on the cell grid", async ({
		page,
	}, info) => {
		await openWithFixture(page);
		const rows = page.locator(".xterm-rows > div");
		for (const [i, text] of EXPECTED.entries())
			await expect(rows.nth(i), `line ${i + 1}`).toHaveText(text);
		// ESC[31m is decoded to a color class, not printed.
		await expect(rows.first().locator("span").first()).toHaveClass(
			/xterm-fg-1/,
		);

		const ascii = await charLefts(page, 2);
		const cell = (ascii?.[1]?.left ?? 0) - (ascii?.[0]?.left ?? 0);
		expect(cell, "cell width from │a").toBeGreaterThan(5);
		const misplaced: string[] = [];
		for (const [row, wide] of [
			[1, 1],
			[2, 1],
			[3, 1],
			[4, 1],
			[5, 2],
		] as const) {
			for (const [i, c] of ((await charLefts(page, row)) ?? []).entries())
				if (Math.abs(c.left - i * wide * cell) > 0.5)
					misplaced.push(
						`line ${row + 1} '${c.ch}' at ${c.left.toFixed(1)}, cell ${(i * wide * cell).toFixed(1)}`,
					);
		}
		const box = await page.locator(".xterm-screen").screenshot();
		await info.attach("terminal-glyphs.png", {
			body: box,
			contentType: "image/png",
		});
		expect(misplaced).toEqual([]);

		// Resizing redraws on the same grid, with the same text.
		await page.setViewportSize({ width: 1100, height: 900 });
		for (const [i, text] of EXPECTED.slice(1, 4).entries())
			await expect(rows.nth(i + 1)).toHaveText(text);
	});
});

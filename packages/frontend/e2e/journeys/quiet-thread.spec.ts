// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Locator, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { test } from "../steps/fixtures";
import { designChat, waitForChat } from "./design-chat";

const BRIEF = "Read the deploy note";
const SAME = "Which environment was it deployed to?";
const SWITCH = "Summarise the note in one line";

async function eventsOf(page: Page, path: string): Promise<CanonicalEvent[]> {
	const res = await page.request.get(`/api${path}/events?limit=200`);
	expect(res.status(), await res.text()).toBe(200);
	return ((await res.json()) as { events: CanonicalEvent[] }).events;
}

/** The turn after the `operators`th message has answered and the thread is completed again. */
async function settled(page: Page, path: string, operators: number) {
	await expect
		.poll(
			async () => {
				const events = await eventsOf(page, path);
				const sent = events.filter((e) => e.kind === "operator_message");
				const last = sent.at(-1);
				return (
					sent.length >= operators &&
					events.some(
						(e) =>
							e.kind === "agent_step" && !!last && e.seq > last.seq && !!e.text,
					)
				);
			},
			{ timeout: 90_000 },
		)
		.toBe(true);
	await waitForChat(page, path, "completed");
}

async function followUp(
	page: Page,
	path: string,
	text: string,
	operators: number,
	harness?: string,
) {
	const res = await page.request.post(`/api${path}/messages`, {
		data: {
			mode: "queue",
			kind: "chat",
			text,
			...(harness ? { harness } : {}),
		},
	});
	expect(res.status(), await res.text()).toBeLessThan(300);
	await settled(page, path, operators);
}

const messageOf = (page: Page, text: string): Locator =>
	page.getByTestId("transcript-operator").filter({ hasText: text });

/** The marks' right edge against the left of every visible text in the transcript. */
async function gutter(page: Page) {
	return page.evaluate(() => {
		const root = document.querySelector('[data-testid="transcript"]');
		const shown = (el: Element | null) => {
			for (let n = el; n && n !== root?.parentElement; n = n.parentElement) {
				const s = getComputedStyle(n);
				if (
					s.display === "none" ||
					s.visibility === "hidden" ||
					s.opacity === "0"
				)
					return false;
			}
			return true;
		};
		const items = Array.from(document.querySelectorAll("[data-rail-item]"))
			.map((el) => el.getBoundingClientRect())
			.filter((r) => r.width > 0 && r.height > 0);
		const lefts: number[] = [];
		const walker = document.createTreeWalker(
			root as Node,
			NodeFilter.SHOW_TEXT,
		);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			if (!n.textContent?.trim() || !shown(n.parentElement)) continue;
			const range = document.createRange();
			range.selectNodeContents(n);
			for (const r of Array.from(range.getClientRects()))
				if (r.width > 0 && r.height > 0) lefts.push(r.left);
		}
		return {
			marks: items.length,
			texts: lefts.length,
			markRight: Math.max(...items.map((r) => r.right)),
			textLeft: Math.min(...lefts),
		};
	});
}

// The page fixture removes what a test created, so one thread serves every step.
test("a quiet thread says one thing at the agent switch, keeps its marks in the gutter and opens what the agent got three ways", async ({
	page,
}) => {
	test.setTimeout(540_000);
	const path = await designChat(page, BRIEF, "completed");
	const open = (query = "") => page.goto(`${path}${query}`);

	await test.step("a plain follow-up says nothing; the switch to another agent says one thing", async () => {
		await followUp(page, path, SAME, 2);
		await open();
		await expect(messageOf(page, SAME)).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("transcript-divider")).toHaveCount(0);
		await expect(page.getByText(/replayed and dropped/)).toHaveCount(0);

		await followUp(page, path, SWITCH, 3, "opencode");
		await open();
		await expect(messageOf(page, SWITCH)).toBeVisible({ timeout: 30_000 });
		const dividers = page.getByTestId("transcript-divider");
		await expect(dividers).toHaveCount(1);
		await expect(dividers).toContainText("handed off from Claude Code");
		await expect(page.getByText(/replayed and dropped/)).toHaveCount(0);
	});

	for (const width of [1024, 1440]) {
		for (const panel of ["closed", "open"]) {
			await test.step(`the marks sit left of the text at ${width} wide with the panel ${panel}`, async () => {
				await page.setViewportSize({ width, height: 900 });
				await open(panel === "open" ? "?panel=thread" : "");
				await expect(messageOf(page, SWITCH)).toBeVisible({ timeout: 30_000 });
				await expect(page.locator("[data-rail-item]").first()).toBeVisible();
				const g = await gutter(page);
				expect(g.marks).toBeGreaterThan(0);
				expect(g.texts).toBeGreaterThan(0);
				expect(g.markRight).toBeLessThan(g.textLeft);
			});
		}
	}

	await test.step("the marks stay left of the text at 1024 wide after a reload with the panel as wide as it goes", async () => {
		await page.setViewportSize({ width: 1024, height: 900 });
		await open("?panel=thread");
		await expect(messageOf(page, SWITCH)).toBeVisible({ timeout: 30_000 });
		const widthOf = (id: string) =>
			page.getByTestId(id).evaluate((el) => el.getBoundingClientRect().width);
		const before = await widthOf("panel-right");
		await page.getByTestId("panel-right-separator").focus();
		// Home gives the page its least width, so the panel gets all it can.
		await page.keyboard.press("Home");
		await expect
			.poll(() => widthOf("panel-right"))
			.toBeGreaterThan(before + 40);
		// The width is the person's, kept on the server: reload once it is there.
		await expect
			.poll(async () => {
				const r = await page.request.get("/api/settings/person");
				const { values } = (await r.json()) as {
					values: Record<string, string>;
				};
				return Number(values["pl.panelWidth"] ?? 0);
			})
			.toBeGreaterThan(before + 40);
		await page.reload();
		await expect(messageOf(page, SWITCH)).toBeVisible({ timeout: 30_000 });
		await expect
			.poll(() => widthOf("panel-right"))
			.toBeGreaterThan(before + 40);
		await expect(page.locator("[data-rail-item]").first()).toBeVisible();
		const g = await gutter(page);
		expect(g.marks).toBeGreaterThan(0);
		expect(g.texts).toBeGreaterThan(0);
		expect(g.markRight).toBeLessThan(g.textLeft);
	});

	await test.step("the marks are hidden at 390 wide", async () => {
		await page.setViewportSize({ width: 390, height: 844 });
		await open();
		await expect(messageOf(page, SWITCH)).toBeVisible({ timeout: 30_000 });
		await expect(page.locator("[data-rail-item]").first()).toBeHidden();
		expect(
			await page
				.locator("[data-rail-item]")
				.evaluateAll(
					(els) => els.filter((e) => e.getClientRects().length > 0).length,
				),
		).toBe(0);
	});

	await test.step("what the agent got opens by mouse: hover the message, then click", async () => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await open();
		const message = messageOf(page, SAME);
		await expect(message).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("turn-input")).toHaveCount(0);
		await message.hover();
		await message.getByTestId("turn-input-open").click();
		await expect(page.getByTestId("turn-input-part").first()).toContainText(
			SAME,
		);
	});

	await test.step("what the agent got opens by keyboard: focus the message, Shift+F10, the menu item", async () => {
		await open();
		const message = messageOf(page, SAME);
		await expect(message).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("turn-input")).toHaveCount(0);
		await message.focus();
		await page.keyboard.press("Shift+F10");
		const item = page.getByRole("menuitem", { name: "What the agent got" });
		await expect(item).toBeVisible();
		await item.press("Enter");
		await expect(page.getByTestId("turn-input-part").first()).toContainText(
			SAME,
		);
	});

	await test.step("what the agent got opens at 390 wide by tapping the message, then the button", async () => {
		await page.setViewportSize({ width: 390, height: 844 });
		await open();
		const message = messageOf(page, SAME);
		await expect(message).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("turn-input")).toHaveCount(0);
		await message.click();
		const button = message.getByTestId("turn-input-open");
		await expect(button).toBeVisible();
		await button.click();
		await expect(page.getByTestId("turn-input-part").first()).toContainText(
			SAME,
		);
	});
});

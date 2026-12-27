// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

// biome-ignore lint/style/noRestrictedImports: These tests use setContent and create no app data.
import { expect, type Page, test } from "@playwright/test";
import { judgeLongText, type LongText, longText } from "./long-text";

async function check(page: Page, html: string) {
	await page.setContent(html);
	return page.evaluate(longText);
}

/** `n` characters, one sentence. */
const sized = (n: number) => `${"word ".repeat(30).slice(0, n - 1)}.`;
const TWO =
	"New threads start at this level. Change a thread's level in its message box.";
const SHORT_PAIR =
	"Full access, PrismaLens's pick. Your Claude Code settings still apply.";
const LONG = sized(91);
const fault = (
	text: string,
	sentences: number,
	where = "page|p",
): LongText => ({
	where,
	text,
	sentences,
	length: text.length,
	why:
		text.length > 90
			? "over 90 characters"
			: "two or more sentences over 72 characters",
});

test.describe("long text in Chromium", () => {
	test("allows 90 characters and reports 91", async ({ page }) => {
		expect(sized(90)).toHaveLength(90);
		expect(await check(page, `<p>${sized(90)}</p>`)).toEqual([]);
		expect(await check(page, `<p>${LONG}</p>`)).toEqual([
			{
				where: "page|p",
				text: LONG,
				sentences: 1,
				length: 91,
				why: "over 90 characters",
			},
		]);
	});

	test("reports two sentences over 72 characters and allows a short pair", async ({
		page,
	}) => {
		expect(await check(page, `<p>${TWO}</p>`)).toEqual([
			{
				where: "page|p",
				text: TWO,
				sentences: 2,
				length: 76,
				why: "two or more sentences over 72 characters",
			},
		]);
		expect(await check(page, `<p>${SHORT_PAIR}</p>`)).toEqual([]);
	});

	for (const [name, text] of [
		[
			"ellipses",
			"Loading the rest of the output... then the files… and then the other steps",
		],
		[
			"a version",
			"Install version v1.2.3 of the agent on this computer before you start a thread",
		],
		[
			"e.g.",
			"Install a browser on this computer, e.g. Chromium or Edge, then open the pane",
		],
		[
			"a file name",
			"Your rules in opencode.json and ~/.claude/settings.json apply to each new run",
		],
		[
			"a URL",
			"Open https://docs.prismalens.io/agents on the computer that runs your threads",
		],
		[
			"Node.js",
			"PrismaLens needs a current Node.js on this computer before any agent can start",
		],
	] as const)
		test(`counts no sentence end at ${name}`, async ({ page }) => {
			expect(text.length).toBeGreaterThan(72);
			expect(await check(page, `<p>${text}</p>`)).toEqual([]);
		});

	test("joins links and inline code into their block and leaves a button out", async ({
		page,
	}) => {
		expect(
			await check(
				page,
				`<section data-testid="box"><p style="display:flex">New threads start at <code>this</code> level. <a href="#">Change a thread's level</a> in its message box.</p></section>`,
			),
		).toEqual([
			{
				where: "box|p",
				text: "New threads start at this level. Change a thread's level in its message box.",
				sentences: 2,
				length: 76,
				why: "two or more sentences over 72 characters",
			},
		]);
		expect(
			await check(page, `<p>${sized(80)} <button>${sized(40)}</button></p>`),
		).toEqual([]);
	});

	test("reads separate blocks apart", async ({ page }) => {
		expect(
			await check(page, `<div><p>${sized(60)}</p><p>${sized(60)}</p></div>`),
		).toEqual([]);
	});

	for (const [name, open] of [
		["an agent message", '<div data-from="assistant">'],
		["agent prose", '<div data-testid="transcript-prose">'],
		["a user's message", '<div data-testid="transcript-operator">'],
		["preformatted text", "<pre>"],
		["tool output", '<div data-testid="step-output">'],
		["a diff", '<div data-testid="diff-patch">'],
		["release notes", '<div data-testid="about-release-notes">'],
		["a popover", '<div data-float="pop">'],
		["a tooltip", '<div role="tooltip">'],
		["a dialog", '<div role="dialog">'],
		["a menu", '<div role="menu">'],
		["cut kit text", "<div data-full-text>"],
		["a folded message", "<div data-clamp>"],
		["screen-reader text", '<div class="sr-only">'],
		["a one-pixel box", '<div style="width:1px;height:1px;overflow:hidden">'],
		["hidden text", '<div style="display:none">'],
		["a closed disclosure", "<details><summary>More</summary>"],
		["a textarea", "<textarea>"],
		["a code block", "<code style='display:block'>"],
	] as const)
		test(`skips ${name}`, async ({ page }) => {
			const tag = /^<(\w+)/.exec(open)?.[1];
			const inner =
				tag === "textarea" || tag === "code" ? LONG : `<p>${LONG}</p>`;
			expect(await check(page, `${open}${inner}</${tag}>`)).toEqual([]);
		});

	test("reads an open disclosure", async ({ page }) => {
		expect(
			await check(
				page,
				`<details open><summary>More</summary><p>${LONG}</p></details>`,
			),
		).toEqual([fault(LONG, 1)]);
	});
});

test.describe("long text exceptions", () => {
	test("allows a listed text and names an entry nothing matches", () => {
		expect(
			judgeLongText(
				[fault(LONG, 1), fault(TWO, 2)],
				[
					{ text: LONG, reason: "lost work" },
					{ text: "Gone.", reason: "money" },
				],
			),
		).toEqual({ faults: [fault(TWO, 2)], stale: ["Gone."] });
	});
});

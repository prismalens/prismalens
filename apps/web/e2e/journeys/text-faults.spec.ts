// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

// biome-ignore lint/style/noRestrictedImports: These tests use setContent and create no app data.
import { expect, type Page, test } from "@playwright/test";
import { countFaults, ratchetBreaks, textFaults } from "./text-faults";

async function check(page: Page, html: string) {
	await page.setContent(html);
	return page.evaluate(textFaults);
}

test.describe("text faults in Chromium", () => {
	const text = "a very long piece of text";
	test("reports horizontal cuts with the outside-in path", async ({ page }) => {
		expect(
			await check(
				page,
				`<section data-gallery-state="gallery"><div data-kit-state="stage"><div data-testid="box" style="width:30px;overflow:hidden;white-space:nowrap">${text}</div></div></section>`,
			),
		).toEqual([{ kind: "cut-x", where: "gallery>stage>box|div", text }]);
	});
	test("reports vertical cuts", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="height:10px;overflow:hidden">${text}</div>`,
			),
		).toEqual([{ kind: "cut-y", where: "page|div", text }]);
	});
	test("reports ellipsis without full text", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="width:30px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">${text}</div>`,
			),
		).toEqual([{ kind: "cut-x", where: "page|div", text }]);
	});
	test("allows a full-text box", async ({ page }) => {
		expect(
			await check(
				page,
				`<div data-full-text style="width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	test("allows a clamp only inside data-clamp", async ({ page }) => {
		const box = `<div style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1;width:50px;overflow:hidden">${text}</div>`;
		expect(await check(page, `<section data-clamp>${box}</section>`)).toEqual(
			[],
		);
		expect(await check(page, box)).toEqual([
			{ kind: "cut-y", where: "page|div", text },
		]);
	});
	test("allows text reached by horizontal scrolling", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="width:30px;overflow-x:auto;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	test("ignores hidden text", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="display:none;width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	test("ignores transparent text with layout", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="opacity:0;width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	test("ignores a one-pixel screen-reader box", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="width:1px;height:1px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	test("deduplicates identical runs", async ({ page }) => {
		expect(
			await check(
				page,
				`<div style="width:30px;overflow:hidden;white-space:nowrap"><span>${text}</span><span>${text}</span></div>`,
			),
		).toEqual([{ kind: "cut-x", where: "page|div", text }]);
	});
	test("measures a second page in the same context", async ({ page }) => {
		const other = await page.context().newPage();
		await other.setContent(
			`<div style="width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
		);
		expect(await other.evaluate(textFaults)).toEqual([
			{ kind: "cut-x", where: "page|div", text },
		]);
	});
});

test.describe("fault ratchet", () => {
	test("counts runs by checkpoint, kind and location without text", () => {
		expect(
			countFaults("open", [
				{ kind: "cut-x", where: "page|div", text: "one" },
				{ kind: "cut-x", where: "page|div", text: "two" },
				{ kind: "cut-y", where: "page|div", text: "one" },
			]),
		).toEqual({ "open|cut-x|page|div": 2, "open|cut-y|page|div": 1 });
	});
	test("accepts equal counts", () => {
		expect(ratchetBreaks({ a: 2 }, { a: 2 })).toEqual({ over: [], under: [] });
	});
	test("sorts over and under counts including missing keys", () => {
		expect(ratchetBreaks({ z: 2, b: 3, c: 1 }, { a: 1, b: 1, c: 2 })).toEqual({
			over: ["b: 3 (allowed 1)", "z: 2 (allowed 0)"],
			under: ["a: 0 (allowed 1)", "c: 1 (allowed 2)"],
		});
	});
});

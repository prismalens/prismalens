// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Browser, chromium, type Page } from "@playwright/test";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { countFaults, ratchetBreaks, textFaults } from "./journeys/text-faults";

describe("text faults in Chromium", () => {
	let browser: Browser;
	let page: Page;
	beforeAll(async () => {
		browser = await chromium.launch();
	});
	beforeEach(async () => {
		page = await (await browser.newContext()).newPage();
	});
	afterEach(async () => {
		await page.context().close();
	});
	afterAll(async () => {
		await browser.close();
	});
	const check = async (html: string) => {
		await page.setContent(html);
		return page.evaluate(textFaults);
	};
	const text = "a very long piece of text";
	it("reports horizontal cuts with the outside-in path", async () => {
		expect(
			await check(
				`<section data-gallery-state="gallery"><div data-kit-state="stage"><div data-testid="box" style="width:30px;overflow:hidden;white-space:nowrap">${text}</div></div></section>`,
			),
		).toEqual([{ kind: "cut-x", where: "gallery>stage>box|div", text }]);
	});
	it("reports vertical cuts", async () => {
		expect(
			await check(`<div style="height:10px;overflow:hidden">${text}</div>`),
		).toEqual([{ kind: "cut-y", where: "page|div", text }]);
	});
	it("reports ellipsis without full text", async () => {
		expect(
			await check(
				`<div style="width:30px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">${text}</div>`,
			),
		).toEqual([{ kind: "cut-x", where: "page|div", text }]);
	});
	it("allows a full-text box", async () => {
		expect(
			await check(
				`<div data-full-text style="width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	it("allows a clamp only inside data-clamp", async () => {
		const box = `<div style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1;width:50px;overflow:hidden">${text}</div>`;
		expect(await check(`<section data-clamp>${box}</section>`)).toEqual([]);
		expect(await check(box)).toEqual([
			{ kind: "cut-y", where: "page|div", text },
		]);
	});
	it("allows text reached by horizontal scrolling", async () => {
		expect(
			await check(
				`<div style="width:30px;overflow-x:auto;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	it("ignores hidden text", async () => {
		expect(
			await check(
				`<div style="display:none;width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	it("ignores transparent text with layout", async () => {
		expect(
			await check(
				`<div style="opacity:0;width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	it("ignores a one-pixel screen-reader box", async () => {
		expect(
			await check(
				`<div style="width:1px;height:1px;overflow:hidden;white-space:nowrap">${text}</div>`,
			),
		).toEqual([]);
	});
	it("deduplicates identical runs", async () => {
		expect(
			await check(
				`<div style="width:30px;overflow:hidden;white-space:nowrap"><span>${text}</span><span>${text}</span></div>`,
			),
		).toEqual([{ kind: "cut-x", where: "page|div", text }]);
	});
	it("measures a second page in the same context", async () => {
		const other = await page.context().newPage();
		await other.setContent(
			`<div style="width:30px;overflow:hidden;white-space:nowrap">${text}</div>`,
		);
		expect(await other.evaluate(textFaults)).toEqual([
			{ kind: "cut-x", where: "page|div", text },
		]);
	});
});

describe("fault ratchet", () => {
	it("counts runs by checkpoint, kind and location without text", () => {
		expect(
			countFaults("open", [
				{ kind: "cut-x", where: "page|div", text: "one" },
				{ kind: "cut-x", where: "page|div", text: "two" },
				{ kind: "cut-y", where: "page|div", text: "one" },
			]),
		).toEqual({ "open|cut-x|page|div": 2, "open|cut-y|page|div": 1 });
	});
	it("accepts equal counts", () => {
		expect(ratchetBreaks({ a: 2 }, { a: 2 })).toEqual({ over: [], under: [] });
	});
	it("sorts over and under counts including missing keys", () => {
		expect(ratchetBreaks({ z: 2, b: 3, c: 1 }, { a: 1, b: 1, c: 2 })).toEqual({
			over: ["b: 3 (allowed 1)", "z: 2 (allowed 0)"],
			under: ["a: 0 (allowed 1)", "c: 1 (allowed 2)"],
		});
	});
});

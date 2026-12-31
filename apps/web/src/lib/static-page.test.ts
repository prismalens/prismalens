// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { frameDoc, pageFileName, savedPage } from "./static-page";

const bytes = (s: string) => new TextEncoder().encode(s).length;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the claim.
const UNSAFE = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/;

describe("pageFileName", () => {
	it.each([
		["quotes", 'say "hi" now', "sayhinow"],
		["slashes", "a/b\\c", "abc"],
		["colons", "db: pool", "dbpool"],
		["control characters", "in\u0000vo\u0007i\u001fce\u009f", "invoice"],
		["bidi controls", "in\u202evo\u2066ic\u200fe\u061c", "invoice"],
		["angle brackets and wildcards", "<a>|b?*", "ab"],
	])("is safe on every system for %s", (_, title, letters) => {
		const name = pageFileName(title);
		expect(name.endsWith(".html")).toBe(true);
		expect(name).not.toMatch(UNSAFE);
		expect(name).not.toMatch(BIDI);
		expect(name.slice(0, -5).replace(/[^a-z]/gi, "")).toBe(letters);
	});

	it.each([
		["non-English text", "Отчёт 東京 état", "Отчёт 東京 état.html"],
		["emoji", "Pool 🌙 night", "Pool 🌙 night.html"],
		["nothing", "", "page.html"],
		["only dots", "...", "page.html"],
	])("names %s", (_, title, name) => {
		expect(pageFileName(title)).toBe(name);
	});

	it("cuts 120 four-byte characters to 200 bytes without splitting one", () => {
		const name = pageFileName("𝔸".repeat(120));
		expect(name).toBe(`${"𝔸".repeat(50)}.html`);
		expect(bytes(name.slice(0, -5))).toBe(200);
	});

	it.each(["CON", "nul", "COM1", "LPT9", "aux"])(
		"does not use the Windows reserved name %s as is",
		(title) => {
			const name = pageFileName(title);
			expect(name.endsWith(".html")).toBe(true);
			expect(name).not.toMatch(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i);
		},
	);
});

describe("savedPage", () => {
	const title = 'Pool "><script>alert(1)</script> & co';
	const html = `</iframe><script>alert(2)</script><p title="q">"&amp;'</p>`;

	it.each([
		["light", [], null],
		["dark", ["links", "forms"], "Left out of this page: links, forms."],
	] as const)(
		"keeps the page and the title inside one locked frame (%s)",
		(theme, leftOut, sentence) => {
			const page = { html, leftOut: [...leftOut] };
			const doc = new DOMParser().parseFromString(
				savedPage(title, page, theme),
				"text/html",
			);
			const frames = doc.querySelectorAll("iframe");
			expect(frames).toHaveLength(1);
			expect(doc.querySelectorAll("script")).toHaveLength(0);
			expect(frames[0]?.getAttribute("sandbox")).toBe("");
			expect(frames[0]?.getAttribute("title")).toBe(title);
			expect(frames[0]?.getAttribute("srcdoc")).toBe(frameDoc(page, theme));
			expect(doc.querySelector("title")?.textContent).toBe(title);
			const above = [...doc.body.querySelectorAll("*")]
				.filter((el) => el.textContent?.trim().startsWith("Left out"))
				.map((el) => [
					el.textContent?.trim(),
					Boolean(
						el.compareDocumentPosition(frames[0] as Node) &
							Node.DOCUMENT_POSITION_FOLLOWING,
					),
				]);
			expect(above.at(-1) ?? null).toEqual(sentence && [sentence, true]);
		},
	);
});

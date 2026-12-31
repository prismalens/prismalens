// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, expect, it } from "vitest";
import { copySelectionAsMarkdown } from "./markdown";

const CHIP = '{"chip":"ref","ref":{"kind":"file","id":"src/pool.ts","label":"src/pool.ts"}}';

afterEach(() => {
	document.body.innerHTML = "";
});

/** Copies from `from` characters into the first text to `to` characters into the last. */
function copied(html: string, from: number, to: number) {
	const root = document.createElement("div");
	root.dataset.copyMarkdown = "";
	root.innerHTML = html;
	document.body.append(root);
	const texts: Text[] = [];
	const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	while (walk.nextNode()) texts.push(walk.currentNode as Text);
	const range = document.createRange();
	range.setStart(texts[0] as Text, from);
	range.setEnd(texts.at(-1) as Text, to);
	const sel = document.getSelection();
	sel?.removeAllRanges();
	sel?.addRange(range);
	const data = new DataTransfer();
	copySelectionAsMarkdown({
		clipboardData: data,
		preventDefault: () => {},
	} as unknown as ClipboardEvent);
	const out = document.createElement("div");
	out.innerHTML = data.getData("text/html");
	return {
		chips: Array.from(out.querySelectorAll<HTMLElement>("[data-chip]"), (c) => [
			c.dataset.chip,
			c.textContent,
		]),
		words: out.textContent,
	};
}

const chip = `<a href="/f"${` data-chip='${CHIP}'`}>src/pool.ts</a>`;

it.each([
	["whole, with words before it", `<p>See ${chip}</p>`, 0, 11, [[CHIP, "src/pool.ts"]], "See src/pool.ts"],
	["cut at its end", `<p>See ${chip}</p>`, 0, 3, [], "See src"],
	["cut at its start", `<p>${chip} now</p>`, 4, 4, [], "pool.ts now"],
])("a chip selected %s carries what it stands for only when whole", (_case, html, from, to, chips, words) => {
	expect(copied(html, from, to)).toEqual({ chips, words });
});

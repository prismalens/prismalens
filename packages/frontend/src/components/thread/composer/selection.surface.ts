// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** Selected transcript text: the floating bar (`more`) and right-click hold the same rows. */
export const selectionSurface = defineSurface({
	id: "selection",
	label: "Selection actions",
	menus: {
		context: [
			"selection.copy",
			"-",
			"selection.quote",
			"selection.askNew",
			"selection.quoteIn",
			"selection.aside",
		],
		more: [
			"selection.quote",
			"selection.askNew",
			"selection.quoteIn",
			"selection.aside",
		],
	},
	states: { default: "selection-menu", phone: "selection-menu" },
	marks: [],
	data: ["src/components/thread/composer/quote-target.ts#selectionCtx"],
	words: {},
	why: {
		line: "Selecting transcript text offers Quote, Ask in a new thread, Quote in another thread and an aside, from a floating bar or right-click.",
		issue: 1024,
	},
	tests: ["src/components/thread/composer/QuotePopover.test.tsx"],
});

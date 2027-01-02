// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

// The menu part's keyboard and focus table. Each row is one story in `menu.stories.tsx`,
// whose name states the row and whose `play` tests it.
export const uiMenu = define.behaviour({
	id: "ui-menu",
	class: "composite",
	label:
		"A menu of actions from a button or a right-click: arrows wrap, typing finds, Escape and Tab close, a submenu opens beside",
	owner: { module: "src/components/ui/menu.tsx", export: "Menu" },
	standard: [
		"https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/",
		"https://www.w3.org/WAI/ARIA/apg/patterns/menubar/",
	],
	rows: [
		"named",
		"opens-first",
		"up-opens-last",
		"click-opens",
		"arrows-wrap",
		"home-end",
		"typeahead",
		"disabled",
		"runs",
		"keeps-open",
		"escape-returns",
		"tab-closes",
		"outside-press",
		"submenu",
		"context-keys",
		"context-press",
		"in-dialog",
		"opens-dialog",
		"opened-at-point",
		"opened-by-key",
		"reopens",
		"long",
		"in-scroller",
	],
	keywords: ["menu", "dropdown", "submenu", "context", "right-click", "part"],
});

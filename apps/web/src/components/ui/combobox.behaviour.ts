// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

// The combobox part's keyboard and focus table. Each row is one story in
// `combobox.stories.tsx`, whose name states the row and whose `play` tests it.
export const uiCombobox = define.behaviour({
	id: "ui-combobox",
	class: "composite",
	label:
		"One choice from a list that typing narrows: focus stays in the search field, arrows move the highlight, Enter chooses",
	owner: { module: "src/components/ui/combobox.tsx", export: "Combobox" },
	standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/combobox/"],
	rows: [
		"named",
		"opens",
		"opens-first",
		"arrows-wrap",
		"caret-keys",
		"filters",
		"no-match",
		"picks",
		"composing-enter",
		"disabled-option",
		"escape-returns",
		"tab-closes",
		"outside-press",
		"button-closes",
		"starts-fresh",
		"opened-by-code",
		"kept-open",
		"long",
		"in-scroller",
		"in-dialog",
		"disabled",
	],
	keywords: ["combobox", "search", "filter", "options", "listbox", "part"],
});

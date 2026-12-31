// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const picker = define.behaviour({
	id: "picker",
	class: "composite",
	label:
		"A list to pick one from, optionally searchable, with a rail of tiles and a row control",
	owner: { module: "src/components/kit/PickerList.tsx", export: "PickerList" },
	standard: [
		"https://www.w3.org/WAI/ARIA/apg/patterns/listbox/",
		"https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/",
		"https://www.w3.org/WAI/ARIA/apg/patterns/tabs/",
	],
	rows: [
		"open-focus",
		"down",
		"up",
		"type-filters",
		"ime",
		"enter-picks",
		"escape",
		"tab",
		"shift-tab",
		"right-control",
		"caret-mid",
		"control-enter",
		"control-back",
		"control-down",
		"left-rail",
		"rail-walk",
		"rail-right",
		"star-exposed",
		"star-keyboard",
		"star-click",
		"star-tap",
	],
	lint: "L10",
	states: {
		default: "picker-effort",
		phone: "picker-model",
		search: "picker-model",
		mode: "picker-mode",
		rail: "picker-rail",
	},
	keywords: [
		"list",
		"pick",
		"choose",
		"select",
		"option",
		"search",
		"filter",
		"combobox",
		"autocomplete",
		"picker",
		"rail",
		"star",
		"keyboard",
		"arrow",
	],
});

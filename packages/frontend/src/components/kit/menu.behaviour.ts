// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const menu = define.behaviour({
	id: "menu",
	class: "composite",
	label: "A menu of actions opened from a button or a right-click",
	owner: { module: "src/components/kit/MenuImpl.tsx", export: "Menu" },
	standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/"],
	rows: [
		"enter-opens",
		"space-opens",
		"down-opens",
		"arrows-move",
		"escape-returns",
		"tab-closes",
		"shift-f10",
	],
	states: { default: "menu-open", phone: "menu-open", context: "menu-context" },
	keywords: ["menu", "dropdown", "more", "context", "right-click", "actions"],
});

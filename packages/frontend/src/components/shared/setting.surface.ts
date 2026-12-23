// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const settingsRow = defineSurface({
	id: "settings.row",
	object: "setting",
	label: "Setting actions",
	menus: {
		context: [
			"setting.undo",
			"setting.reset",
			"-",
			"setting.copyValue",
			"setting.copyLink",
		],
	},
	states: { default: "settings-rows", phone: "settings-rows" },
	marks: [],
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const shortcutsList = define.setting({
	id: "shortcuts.list",
	page: "shortcuts",
	group: "Shortcuts",
	label: "Keyboard shortcuts",
	sentence: "Every key the app reads, and its remap.",
	also: "keys hotkeys remap",
	nav: true,
});

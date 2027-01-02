// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

// The dialog part's keyboard and focus table. Each row is one story in `dialog.stories.tsx`,
// whose name states the row and whose `play` tests it.
export const uiDialog = define.behaviour({
	id: "ui-dialog",
	class: "layer",
	label:
		"A modal dialog: focus moves in and stays in, Escape, the scrim and Close return it to the opener, the page behind is inert",
	owner: { module: "src/components/ui/dialog.sdk.tsx", export: "Dialog" },
	standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/"],
	rows: [
		"opens",
		"named",
		"focus-first",
		"focus-named",
		"tab-stays",
		"escape-returns",
		"composing-escape",
		"scrim-closes",
		"close-returns",
		"page-inert",
		"held",
		"nested",
		"body-scrolls",
		"in-scroller",
		"opened-by-code",
		"opener-gone",
	],
	keywords: ["dialog", "modal", "scrim", "focus trap", "escape", "part"],
});

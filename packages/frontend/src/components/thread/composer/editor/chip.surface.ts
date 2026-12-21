// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const attachmentChip = defineSurface({
	id: "attachment.chip",
	object: "chip",
	label: "Attachment actions",
	menus: {
		context: ["chip.expand", "chip.open", "chip.copy", "-", "chip.remove"],
		// The design matrix draws it; the chip itself shows only its icons.
		more: ["chip.expand", "chip.open", "chip.copy", "-", "chip.remove"],
	},
	states: {
		default: "composer-chips",
		phone: "composer-chips",
		folded: "composer-paste-fold",
	},
	marks: [],
	data: [
		"src/lib/api/hooks/use-drafts-orpc.ts#useServerDraft",
		"src/lib/api/hooks/use-drafts-orpc.ts#useSaveDraft",
		"src/lib/api/hooks/use-drafts-orpc.ts#useDraftAttachments",
		"src/components/thread/composer/editor/chip-kinds.tsx#chipKinds",
	],
	words: { conditions: ["huge.paste"] },
	why: {
		line: "A file, paste, quote, reference or command in the message box is a chip, and its menu opens, copies, expands to text or removes it.",
		issue: 1127,
	},
	tests: [
		"src/components/thread/Composer.test.tsx",
		"e2e/journeys/composer-keys.spec.ts",
		"e2e/journeys/long-thread.spec.ts",
	],
});

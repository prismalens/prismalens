// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const formDialog = define.behaviour({
	id: "form-dialog",
	class: "input",
	label:
		"A dialog the person fills in: Cancel and the verb, Discard changes before typed text is lost, held while saving, the failure inside",
	owner: {
		module: "src/components/shared/FormDialog.tsx",
		export: "FormDialog",
	},
	standard: [
		"packages/frontend/design/GUIDELINES.md",
		"https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/",
	],
	rows: [
		"dismiss",
		"discard-changes",
		"held-while-working",
		"failure-inside",
		"submit-keys",
		"focus",
		"focus-returns",
		"second-action",
	],
	keywords: ["form", "dialog", "modal", "edit", "add", "rename", "wizard"],
});

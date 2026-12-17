// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const confirm = define.behaviour({
	id: "confirm",
	class: "layer",
	label:
		"One question before work is lost, an agent stops or safety drops; what can be undone runs at once with Undo",
	owner: { module: "src/components/shared/Confirm.tsx", export: "Confirm" },
	standard: [
		"packages/frontend/design/GUIDELINES.md",
		"https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/",
	],
	rows: [
		"focus-by-tone",
		"dismiss",
		"held-while-working",
		"failure-inside",
		"second-action",
		"focus-returns",
	],
	keywords: ["confirm", "dialog", "alert", "delete", "remove", "undo", "sure"],
});

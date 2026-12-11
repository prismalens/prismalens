// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const textFit = define.behaviour({
	id: "text-fit",
	class: "composite",
	label:
		"Text that doesn't fit is cut with its whole text one hover away, or wraps",
	owner: { module: "src/components/kit/Text.tsx", export: "Text" },
	standard: ["packages/frontend/design/GUIDELINES.md"],
	rows: ["cut-shows-whole", "fits-no-hint", "touch-wraps", "wrap-breaks"],
	states: { default: "text-fit", phone: "text-fit" },
	keywords: ["truncate", "ellipsis", "overflow", "clip", "long text", "wrap"],
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const read = define.behaviour({
	id: "read",
	class: "async",
	label:
		"A read says loading, failed or empty only when it knows; a failed one retries what failed",
	owner: { module: "src/components/kit/Read.tsx", export: "Read" },
	standard: ["packages/frontend/design/GUIDELINES.md"],
	rows: [
		"precedence",
		"disabled",
		"loading",
		"first-failure",
		"true-empty",
		"cached-empty-refetch-failed",
		"cached-data-refetch-failed",
		"retry",
	],
	lint: "L13",
	keywords: [
		"read",
		"query",
		"loading",
		"empty",
		"failed",
		"retry",
		"refetch",
		"stale",
		"data",
	],
});

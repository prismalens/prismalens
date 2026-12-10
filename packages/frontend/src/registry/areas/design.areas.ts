// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const design = define.area({
	id: "design",
	label: "The design gallery the kit's behaviour tests run on",
	roots: [
		"packages/frontend/src/routes/[_]design.tsx",
		"packages/frontend/src/design",
	],
});

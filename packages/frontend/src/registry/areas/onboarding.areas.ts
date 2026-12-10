// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const onboarding = define.area({
	id: "onboarding",
	label: "First run: welcome, pairing and setup",
	roots: [
		"packages/frontend/src/routes/welcome.tsx",
		"packages/frontend/src/routes/pair.tsx",
		"packages/frontend/src/components/welcome",
		"packages/frontend/src/components/setup",
	],
});

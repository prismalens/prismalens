// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const onboarding = define.area({
	id: "onboarding",
	label: "First run: welcome, pairing and setup",
	roots: [
		"apps/web/src/routes/welcome.tsx",
		"apps/web/src/routes/pair.tsx",
		"apps/web/src/components/welcome",
	],
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const home = define.area({
	id: "home",
	label: "Home: the composer and needs",
	roots: [
		"apps/web/src/routes/_authenticated/index.tsx",
		"apps/web/src/components/home",
		"apps/web/src/components/attention",
		"apps/runtime/src/threads/attention",
		"apps/runtime/src/host/push",
	],
});

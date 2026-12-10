// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const home = define.area({
	id: "home",
	label: "Home: the composer, needs, the inbox and the overview",
	roots: [
		"packages/frontend/src/routes/_authenticated/index.tsx",
		"packages/frontend/src/routes/_authenticated/events.tsx",
		"packages/frontend/src/components/home",
		"packages/frontend/src/components/inbox",
		"packages/frontend/src/components/overview",
		"packages/frontend/src/components/attention",
		"packages/api/src/modules/attention",
		"packages/api/src/modules/events",
		"packages/api/src/modules/push",
	],
});

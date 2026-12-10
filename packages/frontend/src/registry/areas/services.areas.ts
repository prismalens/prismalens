// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const services = define.area({
	id: "services",
	label: "Services: the list, a service and its team",
	roots: [
		"packages/frontend/src/routes/_authenticated/services",
		"packages/frontend/src/components/services",
		"packages/api/src/modules/services",
	],
});

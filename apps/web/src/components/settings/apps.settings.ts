// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const appsConnected = define.setting({
	id: "apps.connected",
	page: "apps",
	label: "Connected apps",
	sentence: "Apps that read and start your threads, and what each may do.",
	also: "mcp claude code codex connect disconnect outside",
	nav: true,
});

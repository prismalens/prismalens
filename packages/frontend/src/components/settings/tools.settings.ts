// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const toolsOwn = define.setting({
	id: "tools.own",
	page: "tools",
	label: "In one agent's own setup",
	sentence: "MCP servers you set up in an agent, ready to share.",
	also: "mcp server share copy",
	nav: true,
});

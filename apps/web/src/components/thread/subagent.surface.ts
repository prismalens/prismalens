// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

export const subagentNode = defineSurface({
	id: "subagent.node",
	label: "Sub-agent actions",
	menus: { context: ["subagent.open", "subagent.retry", "subagent.copyTitle"] },
	states: { default: "subagent-node", phone: "subagent-node" },
	marks: ["status"],
});

/** A sub-agent's pane head: right-click and the menu keys. */
export const subagentPane = defineSurface({
	id: "subagent.pane",
	label: "Sub-agent actions",
	menus: { context: ["subagent.continue", "subagent.copyTitle"] },
	states: { default: "subagent-pane-ended", phone: "subagent-pane-ended" },
	marks: ["status"],
});

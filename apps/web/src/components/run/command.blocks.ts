// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** A command a page suggests you run next, or a path to copy. */
export interface NextCommandData {
	command: string;
	/** A path, or a command this place only copies: no Send to terminal. */
	copyOnly?: boolean;
}

export const nextCommandBlock = define.block<NextCommandData>({
	id: "next.command",
	label: "Next command",
	copyLabel: "Copy command",
	fold: "read",
	text: (d) => d.command,
	command: (d) => (d.copyOnly ? null : d.command),
	source: () => ({ kind: "thread", item: "transcript" }),
	marks: [],
	states: { default: "block-next-command", phone: "block-next-command" },
});

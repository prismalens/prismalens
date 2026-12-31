// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CommandParts } from "@/components/ui/command";

/** The command list's parts for a searched list whose rows a Picker can't draw. */
export const Listbox = Object.assign(CommandParts.Root, {
	Search: CommandParts.Input,
	Items: CommandParts.List,
	Option: CommandParts.Item,
});

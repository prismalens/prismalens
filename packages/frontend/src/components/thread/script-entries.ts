// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScript } from "@prismalens/contracts";
import {
	ArrowDown,
	ArrowUp,
	CircleStop,
	Copy,
	MessageSquarePlus,
	Pencil,
	Play,
	SquareTerminal,
	Trash2,
} from "lucide-react";
import type { MenuEntry } from "@/components/kit/Menu";
import { copyText } from "@/lib/clipboard";
import { compose } from "@/lib/compose";
import type { useScript } from "./ScriptPlay";

/** One script's menu, the same in a thread and on its project's page. */
export function scriptEntries({
	script: s,
	run,
	message,
	onEdit,
	onRemove,
	onUp,
	onDown,
}: {
	script: ProjectScript;
	/** Absent where this device opens no terminal, or its folder is not here. */
	run?: ReturnType<typeof useScript>;
	/** There is a message box to add it to. */
	message?: boolean;
	onEdit?: () => void;
	onRemove?: () => void;
	/** Its place in the list is the order scripts of one moment run in. */
	onUp?: () => void;
	onDown?: () => void;
}): MenuEntry[] {
	const entries: MenuEntry[] = [];
	if (run?.running)
		entries.push(
			{
				id: "script-open",
				label: "Open its terminal",
				icon: SquareTerminal,
				onSelect: run.press,
			},
			{
				id: "script-stop",
				label: "Stop",
				icon: CircleStop,
				onSelect: run.stop,
			},
		);
	else if (run)
		entries.push({
			id: "script-run",
			label: "Run",
			icon: Play,
			onSelect: run.press,
		});
	if (run) entries.push({ id: "sep-script", separator: true });
	if (message)
		entries.push({
			id: "script-message",
			label: "Add to message",
			icon: MessageSquarePlus,
			onSelect: () => compose(s.line ?? s.command),
		});
	entries.push({
		id: "script-copy",
		label: "Copy command",
		icon: Copy,
		onSelect: () => void copyText(s.line ?? s.command),
	});
	if (onEdit)
		entries.push(
			{ id: "sep-own", separator: true },
			{ id: "script-edit", label: "Edit…", icon: Pencil, onSelect: onEdit },
		);
	if (onUp)
		entries.push({
			id: "script-up",
			label: "Move up",
			icon: ArrowUp,
			onSelect: onUp,
		});
	if (onDown)
		entries.push({
			id: "script-down",
			label: "Move down",
			icon: ArrowDown,
			onSelect: onDown,
		});
	if (onRemove)
		entries.push({
			id: "script-remove",
			label: "Remove…",
			icon: Trash2,
			onSelect: onRemove,
		});
	return entries;
}

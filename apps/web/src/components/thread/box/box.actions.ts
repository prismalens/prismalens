// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ArrowDown,
	ArrowUp,
	CircleStop,
	Copy,
	Eye,
	FolderOpen,
	Gauge,
	Info,
	MessageSquarePlus,
	Pencil,
	RotateCcw,
	Trash2,
} from "lucide-react";
import { defineAction } from "@/components/kit/actions";
import { PlaySign, TerminalSign } from "@/components/kit/signs";
import { copyText } from "@/lib/clipboard";
import { compose } from "@/lib/compose";
import type { DetailsCtx } from "../panel/details.actions";
import { type BoxBlockId, boxBlock } from "./box-blocks";

export const boxOpenProject = defineAction({
	id: "details.openProject",
	label: "Open project",
	icon: FolderOpen,
	when: (f) => !!f.is?.inProject,
	run: (c) => c.box?.openProject?.(),
});

export const boxCopyPath = defineAction({
	id: "details.copyPath",
	label: "Copy path",
	icon: Copy,
	when: (f) => !!f.is?.hasPath,
	run: (c) => void copyText(c.box?.path ?? ""),
});

export const boxOpenUsage = defineAction({
	id: "details.openUsage",
	label: "Open usage",
	icon: Gauge,
	when: (f) => !!f.is?.context,
	run: (c) => c.box?.openUsage?.(),
});

export const boxWhatFills = defineAction({
	id: "details.whatFills",
	label: "What fills it",
	icon: Info,
	when: (f) => !!f.is?.context,
	run: (c) => c.box?.whatFills?.(),
});

const LAST = "It grows while the agent works, so it stays last";

export const boxMoveUp = defineAction({
	id: "details.moveUp",
	label: "Move up",
	icon: ArrowUp,
	when: (f) => !!f.is?.section,
	disabled: (f) => (f.is?.lastSection ? LAST : !f.is?.canUp),
	run: (c) => c.box?.move?.(-1),
});

export const boxMoveDown = defineAction({
	id: "details.moveDown",
	label: "Move down",
	icon: ArrowDown,
	when: (f) => !!f.is?.section,
	disabled: (f) => (f.is?.lastSection ? LAST : !f.is?.canDown),
	run: (c) => c.box?.move?.(1),
});

/** One section's tick; the menu stays, so a person ticks several in one go. */
const shows = (id: BoxBlockId) => ({
	label: boxBlock(id).label,
	icon: Eye,
	staysOpen: true,
	concurrency: "every" as const,
	checked: (c: DetailsCtx) => !!c.box?.shows(id),
	run: (c: DetailsCtx) => c.box?.toggle(id),
});

export const boxShowProject = defineAction({
	id: "details.show.project",
	...shows("project"),
});
export const boxShowContext = defineAction({
	id: "details.show.context",
	...shows("context"),
});
export const boxShowSchedules = defineAction({
	id: "details.show.schedules",
	...shows("schedules"),
});
export const boxShowScripts = defineAction({
	id: "details.show.scripts",
	...shows("scripts"),
});
export const boxShowSubagents = defineAction({
	id: "details.show.subagents",
	...shows("subagents"),
});

export const boxReset = defineAction({
	id: "details.resetBox",
	label: "Reset to default",
	icon: RotateCcw,
	staysOpen: true,
	concurrency: "every",
	disabled: (f) => !f.is?.changedBox,
	run: (c) => c.box?.reset(),
});

export const scriptRun = defineAction({
	id: "details.runScript",
	label: "Run",
	icon: PlaySign,
	when: (f) => !!f.is?.scriptRunnable && !f.is.scriptRunning,
	run: (c) => c.script?.press(),
});

export const scriptTerminal = defineAction({
	id: "details.openScript",
	label: "Open its terminal",
	icon: TerminalSign,
	when: (f) => !!f.is?.scriptRunning,
	run: (c) => c.script?.press(),
});

export const scriptStop = defineAction({
	id: "details.stopScript",
	label: "Stop",
	icon: CircleStop,
	when: (f) => !!f.is?.scriptRunning,
	run: (c) => c.script?.stop(),
});

export const scriptToMessage = defineAction({
	id: "details.quoteScript",
	label: "Add to message",
	icon: MessageSquarePlus,
	when: (f) => !!f.is?.script,
	run: (c) => c.script && compose(c.script.command),
});

export const scriptCopy = defineAction({
	id: "details.copyScript",
	label: "Copy command",
	icon: Copy,
	when: (f) => !!f.is?.script,
	run: (c) => void copyText(c.script?.command ?? ""),
});

export const scriptEdit = defineAction({
	id: "details.editScript",
	label: "Edit…",
	icon: Pencil,
	when: (f) => !!f.is?.script && !!f.is.ownScript,
	run: (c) => c.script?.edit(),
});

export const scriptMoveUp = defineAction({
	id: "details.moveScriptUp",
	label: "Move up",
	icon: ArrowUp,
	when: (f) => !!f.is?.script && !!f.is.canUp,
	run: (c) => c.script?.move?.(-1),
});

export const scriptMoveDown = defineAction({
	id: "details.moveScriptDown",
	label: "Move down",
	icon: ArrowDown,
	when: (f) => !!f.is?.script && !!f.is.canDown,
	run: (c) => c.script?.move?.(1),
});

export const scriptPutBack = defineAction({
	id: "details.putBackScript",
	label: "Put back",
	icon: RotateCcw,
	placement: "form",
	target: (c) => c.appScript?.id ?? "",
	run: (c) => c.appScript?.putBack(),
});

export const scriptRemove = defineAction({
	id: "details.removeScript",
	label: "Remove…",
	icon: Trash2,
	when: (f) => !!f.is?.script && !!f.is.ownScript,
	run: (c) => c.script?.remove(),
});

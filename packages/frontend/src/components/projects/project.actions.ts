// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Copy,
	ExternalLink,
	FolderMinus,
	FolderOpen,
	FolderPlus,
	GitBranchPlus,
	MessagesSquare,
	Palette,
	SquarePen,
	SquareTerminal,
	Trash2,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** A project in the list. */
export interface ProjectCtx {
	/** Its folder, or its git URL when it has none here. */
	path: string;
	newThread: () => void;
	threads: () => void;
	open: () => void;
	changeSign: () => void;
	remove: () => void;
	/** `here`: its folder is on this computer and can be reached. */
	facts: Facts<"here" | "folder" | "opens">;
}
export const projectObject = defineObject<
	ProjectCtx,
	"here" | "folder" | "opens"
>("project");

export const projectNewThread = defineAction({
	id: "project.newThread",
	label: "New thread",
	icon: SquarePen,
	when: (f) => !!f.is?.here,
	run: (c) => c.newThread(),
});
export const projectThreads = defineAction({
	id: "project.threads",
	label: "Threads",
	icon: MessagesSquare,
	run: (c) => c.threads(),
});
export const projectOpen = defineAction({
	id: "project.open",
	label: "Open folder",
	icon: FolderOpen,
	when: (f) => !!f.is?.here && !!f.is?.opens,
	run: (c) => c.open(),
});
export const projectCopyPath = defineAction({
	id: "project.copyPath",
	label: "Copy path",
	icon: Copy,
	when: (f) => !!f.is?.folder,
	run: (c) => void copyText(c.path),
});
export const projectChangeSign = defineAction({
	id: "project.changeSign",
	label: "Change its sign…",
	icon: Palette,
	run: (c) => c.changeSign(),
});
export const projectRemove = defineAction({
	id: "project.remove",
	label: "Remove…",
	icon: Trash2,
	destructive: true,
	run: (c) => c.remove(),
});

/** One folder of a project, on its page. */
export interface ProjectFolderCtx {
	path: string;
	/** Its repository's page on the code host. */
	web?: { host: string; url: string };
	open: () => void;
	commands: () => void;
	leaveOut: (out: boolean) => void;
	remove: () => void;
	startGit: () => Promise<unknown>;
	facts: Facts<
		"here" | "opens" | "hosted" | "several" | "edits" | "added" | "leftOut"
	>;
}
export const projectFolderObject = defineObject<
	ProjectFolderCtx,
	"here" | "opens" | "hosted" | "several" | "edits" | "added" | "leftOut"
>("projectFolder");

export const folderStartGit = defineAction({
	id: "projectFolder.startGit",
	label: "Start git here",
	icon: GitBranchPlus,
	placement: "form",
	target: (c) => c.path,
	run: (c) => c.startGit(),
});

export const folderOpen = defineAction({
	id: "projectFolder.open",
	label: "Open folder",
	icon: FolderOpen,
	when: (f) => !!f.is?.here && !!f.is?.opens,
	run: (c) => c.open(),
});
export const folderCopyPath = defineAction({
	id: "projectFolder.copyPath",
	label: "Copy path",
	icon: Copy,
	run: (c) => void copyText(c.path),
});
export const folderOpenHost = defineAction({
	id: "projectFolder.openHost",
	label: (c) => `Open on ${c.web?.host ?? "its host"}`,
	icon: ExternalLink,
	when: (f) => !!f.is?.hosted,
	run: (c) => void window.open(c.web?.url, "_blank", "noreferrer"),
});
export const folderCommands = defineAction({
	id: "projectFolder.commands",
	label: "Its own commands…",
	icon: SquareTerminal,
	when: (f) => !!f.is?.several && !f.is.leftOut,
	run: (c) => c.commands(),
});
export const folderLeaveOut = defineAction({
	id: "projectFolder.leaveOut",
	label: "Leave out",
	icon: FolderMinus,
	when: (f) => !!f.is?.edits && !!f.is.several && !f.is.added && !f.is.leftOut,
	run: (c) => c.leaveOut(true),
});
export const folderPutBack = defineAction({
	id: "projectFolder.putBack",
	label: "Put back",
	icon: FolderPlus,
	when: (f) => !!f.is?.edits && !!f.is.leftOut,
	run: (c) => c.leaveOut(false),
});
export const folderRemove = defineAction({
	id: "projectFolder.remove",
	label: "Remove from this project",
	icon: Trash2,
	destructive: true,
	when: (f) => !!f.is?.edits && (!!f.is.added || !f.is.here) && !!f.is.several,
	run: (c) => c.remove(),
});

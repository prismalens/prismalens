// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A project in Settings → Projects: right-click, Shift+F10 and a long press. */
export const projectRow = defineSurface({
	id: "project.row",
	label: "Project actions",
	menus: {
		context: [
			"project.newThread",
			"project.threads",
			"-",
			"project.open",
			"project.openIn",
			"project.openTerminal",
			"project.copyPath",
			"project.changeSign",
			"-",
			"project.remove",
		],
	},
	states: { default: "project-rows", phone: "project-rows" },
	marks: ["status", "changeRequest"],
	data: [
		"repositories.list",
		"threads.byProject",
		"projectSettings.openFolder",
	],
	words: { status: ["question", "working"], marks: ["changeRequest"] },
	why: {
		line: "A project says who it is, whether a thread in it waits or works, and starts a thread; what a code host shows stays there.",
		issue: 1020,
	},
	tests: ["src/components/projects/ProjectList.test.tsx"],
});

/** The chevron of a folder's Open button: every app found, then PrismaLens's own terminal. */
export const projectFolderOpenIn = defineSurface({
	id: "projectFolder.openIn",
	label: "Open in",
	menus: {
		more: ["projectFolder.openIn", "-", "projectFolder.openTerminal"],
	},
	states: { default: "project-folders", phone: "project-folders" },
	marks: [],
	words: {},
	data: ["projectSettings.openFolder"],
	why: {
		line: "One menu opens a folder wherever its Open button stands, with the apps this computer has.",
		issue: 1176,
	},
	tests: ["src/components/shared/OpenFolder.test.tsx"],
});

/** A folder on a project's page: its ⋯ and right-click hold the same rows. */
export const projectFolderRow = defineSurface({
	id: "projectFolder.row",
	label: "Folder actions",
	menus: {
		context: [
			"projectFolder.open",
			"projectFolder.openIn",
			"projectFolder.openTerminal",
			"projectFolder.copyPath",
			"projectFolder.openHost",
			"-",
			"projectFolder.commands",
			"projectFolder.leaveOut",
			"projectFolder.putBack",
			"projectFolder.remove",
		],
		more: [
			"projectFolder.open",
			"projectFolder.openIn",
			"projectFolder.openTerminal",
			"projectFolder.copyPath",
			"projectFolder.openHost",
			"-",
			"projectFolder.commands",
			"projectFolder.leaveOut",
			"projectFolder.putBack",
			"projectFolder.remove",
		],
	},
	states: { default: "project-folders", phone: "project-folders" },
	marks: ["branch"],
	data: ["projectSettings.get", "projectSettings.scan", "sources.gitAccess"],
	words: { marks: ["branch"] },
	why: {
		line: "Git belongs to a folder, so its host, branch and trouble stand on that folder's row, also when there is only one.",
		issue: 1020,
	},
	tests: ["src/components/projects/ProjectFolders.test.tsx"],
});

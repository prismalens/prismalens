// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** A project's script in the details box. */
export const threadScript = defineSurface({
	id: "thread.script",
	object: "details",
	label: "Script actions",
	menus: {
		context: [
			"details.runScript",
			"details.openScript",
			"details.stopScript",
			"-",
			"details.quoteScript",
			"details.copyScript",
			"-",
			"details.editScript",
			"details.removeScript",
		],
	},
	states: { default: "details-scripts", phone: "details-scripts" },
	marks: [],
	data: [],
	words: {},
	why: {
		line: "A project's own command runs from the thread that needs it, and only a person's press runs it.",
		issue: 1176,
	},
	tests: ["src/components/thread/box/BoxScripts.test.tsx"],
});

/** A project's saved command on the project's page: its ⋯ and right-click hold the same rows. */
export const projectScript = defineSurface({
	id: "project.script",
	object: "details",
	label: "Script actions",
	menus: {
		context: [
			"details.runScript",
			"details.openScript",
			"details.stopScript",
			"-",
			"details.copyScript",
			"-",
			"details.editScript",
			"details.moveScriptUp",
			"details.moveScriptDown",
			"details.removeScript",
		],
		more: [
			"details.runScript",
			"details.openScript",
			"details.stopScript",
			"-",
			"details.copyScript",
			"-",
			"details.editScript",
			"details.moveScriptUp",
			"details.moveScriptDown",
			"details.removeScript",
		],
	},
	states: { default: "project-scripts", phone: "project-scripts" },
	marks: [],
	data: ["repositories.scripts", "projectSettings.get"],
	words: {},
	why: {
		line: "A person keeps a project's commands where the project is set up, and runs one from there.",
		issue: 1176,
	},
	tests: ["src/components/projects/ProjectScripts.test.tsx"],
});

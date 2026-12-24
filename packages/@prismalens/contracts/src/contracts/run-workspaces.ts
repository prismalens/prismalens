// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	RemoveWorkspaceResultSchema,
	RunWorkspaceDiskSchema,
	RunWorkspaceGlobalSchema,
	RunWorkspaceSettingsSchema,
	RunWorkspacesSchema,
	RunWorkspaceTargetSchema,
	ServiceKeptWorkspacesSchema,
	UpdateRunWorkspaceCopiesSchema,
	WorkspaceRemovalsSchema,
} from "../schemas/run-workspace.js";
import {
	OpenInEditorResultSchema,
	OpenInEditorSchema,
} from "../schemas/thread-context.js";
/** Run workspaces (#925): settings, kept workspaces, removals. */
import { oc } from "./access.js";

const tags = ["run-workspaces"];
const storageResult = z.object({
	bytes: z.number().nonnegative(),
	skipped: z.array(z.object({ path: z.string(), command: z.string() })),
});

const OWNER = {
	access: "owner",
	refusal: "Only the owner can change run workspaces.",
} as const;

export const runWorkspacesContract = {
	clean: oc
		.route({
			method: "POST",
			path: "/settings/run-workspace/clean",
			summary: "Clear caches and disposable run files. Host only",
			tags,
		})
		.meta(OWNER)
		.output(storageResult),
	orphans: oc
		.route({
			method: "GET",
			path: "/settings/run-workspace/orphans",
			summary: "List orphan worktrees with local changes. Host only",
			tags,
		})
		.meta(OWNER)
		.output(storageResult),

	get: oc
		.route({
			method: "GET",
			path: "/settings/run-workspace",
			summary: "Get the global run workspace settings",
			tags,
		})
		.output(RunWorkspaceGlobalSchema),

	update: oc
		.route({
			method: "PUT",
			path: "/settings/run-workspace",
			summary: "Set the global run workspace settings. Host only",
			tags,
		})
		.meta(OWNER)
		.input(RunWorkspaceSettingsSchema)
		.output(RunWorkspaceGlobalSchema),

	updateCopies: oc
		.route({
			method: "PUT",
			path: "/settings/run-workspace/copies",
			summary:
				"Set where a git URL is cloned once; new copies go there. Host only",
			tags,
		})
		.meta(OWNER)
		.input(UpdateRunWorkspaceCopiesSchema)
		.output(RunWorkspaceGlobalSchema),

	removals: oc
		.route({
			method: "GET",
			path: "/settings/run-workspace/removals",
			summary:
				"Recent workspace removals, and kept ones, with the reason for each",
			tags,
		})
		.output(WorkspaceRemovalsSchema),

	kept: oc
		.route({
			method: "GET",
			path: "/settings/run-workspace/kept",
			summary: "Every finished run's kept workspace, with its project",
			tags,
		})
		.output(ServiceKeptWorkspacesSchema),

	disk: oc
		.route({
			method: "GET",
			path: "/settings/run-workspace/disk",
			summary:
				"Every run's workspace with its size, largest first, and the free space where they live",
			tags,
		})
		.output(RunWorkspaceDiskSchema),

	listForRun: oc
		.route({
			method: "GET",
			path: "/threads/{runId}/workspaces",
			summary: "The run's kept workspaces",
			tags,
		})
		.input(z.object({ runId: z.string().uuid() }))
		.output(RunWorkspacesSchema),

	remove: oc
		.route({
			method: "POST",
			path: "/threads/{runId}/workspaces/remove",
			summary: "Remove a kept workspace, changes and all. Host only",
			tags,
		})
		.meta(OWNER)
		.input(RunWorkspaceTargetSchema)
		.output(RemoveWorkspaceResultSchema),

	open: oc
		.route({
			method: "POST",
			path: "/threads/{runId}/workspaces/open",
			summary:
				"Open a kept workspace in this computer's file manager. Host only",
			tags,
		})
		.meta(OWNER)
		.input(RunWorkspaceTargetSchema)
		.output(z.object({ opened: z.boolean() })),

	/** Spawns the editor with an argument array, never a shell (#1024). */
	openInEditor: oc
		.route({
			method: "POST",
			path: "/run-workspaces/{id}/open-in-editor",
			summary:
				"Open a run's workspace, or a file in it, in an editor. Host only",
			tags,
		})
		.meta(OWNER)
		.input(OpenInEditorSchema)
		.output(OpenInEditorResultSchema),
};

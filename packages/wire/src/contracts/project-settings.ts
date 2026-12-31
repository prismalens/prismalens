// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { IdParamSchema } from "../schemas/common.js";
import {
	AddProjectMemberSchema,
	LocateProjectSchema,
	MemberBranchesSchema,
	OpenProjectFolderSchema,
	ProjectMemberParamSchema,
	ProjectSettingsSchema,
	RemoveProjectMemberSchema,
	RenameProjectSchema,
	SetProjectSignSchema,
	UpdateProjectMemberSchema,
	UpdateProjectSettingsSchema,
} from "../schemas/project-settings.js";
import { ProjectSignSchema } from "../schemas/project-sign.js";
/** A project's settings, the repositories in its folder, and where that folder is. */
import { HOST_BROWSER_ONLY, oc } from "./access.js";

const tags = ["repositories"];

const OWNER = {
	access: "owner",
	refusal: "Only the owner can change a project's settings.",
} as const;

export const projectSettingsContract = {
	get: oc
		.route({
			method: "GET",
			path: "/repositories/{id}/settings",
			summary: "A project's own settings, and the repositories in its folder",
			tags,
		})
		.input(IdParamSchema)
		.output(ProjectSettingsSchema),

	update: oc
		.route({
			method: "PATCH",
			path: "/repositories/{id}/settings",
			summary: "Set or reset a project's settings. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(UpdateProjectSettingsSchema)
		.output(ProjectSettingsSchema),

	scan: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/scan",
			summary: "Look for repositories in a project's folder. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(IdParamSchema)
		.output(ProjectSettingsSchema),

	branches: oc
		.route({
			method: "GET",
			path: "/repositories/{id}/members/{memberId}/branches",
			summary:
				"A repository's local branches, to start a thread's worktree from",
			tags,
		})
		.meta({ access: "operate", preview: "choose-repositories" })
		.input(ProjectMemberParamSchema)
		.output(MemberBranchesSchema),

	addMember: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/members",
			summary: "Add a repository from outside a project's folder. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(AddProjectMemberSchema)
		.output(ProjectSettingsSchema),

	updateMember: oc
		.route({
			method: "PATCH",
			path: "/repositories/{id}/members/{memberId}",
			summary:
				"Ignore or restore a repository, or set its own commands. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(UpdateProjectMemberSchema)
		.output(ProjectSettingsSchema),

	removeMember: oc
		.route({
			method: "DELETE",
			path: "/repositories/{id}/members/{memberId}",
			summary:
				"Take an added repository out of a project; its files stay. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(RemoveProjectMemberSchema)
		.output(ProjectSettingsSchema),

	locate: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/locate",
			summary: "Point a project at where its missing folder is now. Owner only",
			tags,
		})
		.meta(OWNER)
		.input(LocateProjectSchema)
		.output(ProjectSettingsSchema),

	rename: oc
		.route({
			method: "PATCH",
			path: "/repositories/{id}",
			summary: "Rename a project",
			tags,
		})
		.meta({
			access: "operate",
			refusal: "This device can view and answer, not change projects.",
		})
		.input(RenameProjectSchema)
		.output(z.object({ name: z.string() })),

	setSign: oc
		.route({
			method: "PUT",
			path: "/repositories/{id}/sign",
			summary:
				"Choose a project's sign: its logo, letter, an icon, an emoji or a picture",
			tags,
		})
		.meta({
			access: "operate",
			refusal: "This device can view and answer, not change projects.",
		})
		.input(SetProjectSignSchema)
		.output(ProjectSignSchema),

	openFolder: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/open",
			summary:
				"Open one of a project's folders in an app or the file manager here. Host only",
			tags,
		})
		.meta(HOST_BROWSER_ONLY)
		.input(OpenProjectFolderSchema)
		.output(z.object({ opened: z.boolean() })),
};

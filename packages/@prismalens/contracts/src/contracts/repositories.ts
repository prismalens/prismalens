// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Repository route contracts
 */
import { oc } from "@orpc/contract";
import { z } from "zod";
import {
	AddProjectScriptSchema,
	AddRepositorySourceSchema,
	BrowseFoldersResultSchema,
	BrowseFoldersSchema,
	IdParamSchema,
	LinkRepositorySchema,
	PaginationSchema,
	PickFolderAvailabilitySchema,
	PickFolderResultSchema,
	ProjectRemovalSchema,
	RemoveProjectSchema,
	RemoveProjectScriptSchema,
	RepositorySchema,
	RepositoryWithServicesSchema,
	RunBaseSchema,
	ServiceRepositorySchema,
	SetRepositoryCredentialSchema,
	UpdateProjectScriptSchema,
} from "../schemas/index.js";
import { ProjectScriptsSchema } from "../schemas/thread-context.js";

export const repositoriesContract = {
	addSource: oc
		.route({
			method: "POST",
			path: "/repositories/source",
			summary:
				"Add a repository by folder path or git URL and link it to a service",
			tags: ["repositories"],
		})
		.input(AddRepositorySourceSchema)
		.output(RepositorySchema),

	/**
	 * List the folders in a folder on the host, for the Add project browser (#1020). Host only.
	 * POST /fs/folders
	 */
	browseFolders: oc
		.route({
			method: "POST",
			path: "/fs/folders",
			summary: "List the folders inside a folder on this computer",
			tags: ["repositories"],
		})
		.input(BrowseFoldersSchema)
		.output(BrowseFoldersResultSchema),

	/**
	 * Whether this client may open the host's folder dialog: the host's owner, with a dialog tool present (#1216).
	 * POST /fs/pick-folder/available
	 */
	pickFolderAvailable: oc
		.route({
			method: "POST",
			path: "/fs/pick-folder/available",
			summary: "Whether this computer can open a native folder dialog for you",
			tags: ["repositories"],
		})
		.input(z.object({}))
		.output(PickFolderAvailabilitySchema),

	/**
	 * Open the host's native folder dialog and answer the folder chosen. Host owner only (#1216).
	 * POST /fs/pick-folder
	 */
	pickFolder: oc
		.route({
			method: "POST",
			path: "/fs/pick-folder",
			summary: "Open a native folder dialog on this computer",
			tags: ["repositories"],
		})
		.input(z.object({}))
		.output(PickFolderResultSchema),

	/**
	 * Start git in a plain folder project: init plus a first commit of what git does not ignore (#1020). Host only.
	 * POST /repositories/:id/git
	 */
	startGit: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/git",
			summary: "Start git in a plain folder project",
			tags: ["repositories"],
		})
		.input(IdParamSchema)
		.output(RepositorySchema),

	/**
	 * Pin a saved git host token to a repository, or set it back to Auto, then validate again (#673)
	 * PATCH /repositories/:id/credential
	 */
	setCredential: oc
		.route({
			method: "PATCH",
			path: "/repositories/{id}/credential",
			summary: "Choose the saved token a repository clones with, or Auto",
			tags: ["repositories"],
		})
		.input(SetRepositoryCredentialSchema)
		.output(RepositorySchema),

	/**
	 * List all repositories
	 * GET /repositories
	 */
	list: oc
		.route({
			method: "GET",
			path: "/repositories",
			summary: "List all repositories",
			tags: ["repositories"],
		})
		.input(
			PaginationSchema.extend({
				connectionId: z.string().uuid().optional(),
				search: z.string().optional(),
			}),
		)
		.output(
			z.object({
				data: z.array(RepositoryWithServicesSchema),
				total: z.number().int(),
			}),
		),

	/**
	 * Count unlinked repositories (not linked to any service)
	 * GET /repositories/unlinked-count
	 */
	unlinkedCount: oc
		.route({
			method: "GET",
			path: "/repositories/unlinked-count",
			summary: "Count repositories not linked to any service",
			tags: ["repositories"],
		})
		.input(z.object({}))
		.output(z.object({ count: z.number().int() })),

	/**
	 * Get a repository by ID
	 * GET /repositories/:id
	 */
	get: oc
		.route({
			method: "GET",
			path: "/repositories/{id}",
			summary: "Get repository by ID",
			tags: ["repositories"],
		})
		.input(IdParamSchema)
		.output(RepositoryWithServicesSchema),

	/**
	 * The branch and commit a new thread's copy starts from, read now (#1239)
	 * GET /repositories/:id/run-base
	 */
	runBase: oc
		.route({
			method: "GET",
			path: "/repositories/{id}/run-base",
			summary: "What a new thread on this project starts from",
			tags: ["repositories"],
		})
		.input(IdParamSchema)
		.output(RunBaseSchema),

	/**
	 * Link a repository to a service
	 * POST /repositories/:id/link
	 */
	link: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/link",
			summary: "Link repository to service",
			tags: ["repositories"],
		})
		.input(IdParamSchema.merge(LinkRepositorySchema))
		.output(ServiceRepositorySchema),

	/**
	 * Unlink a repository from a service
	 * DELETE /repositories/:id/unlink/:serviceId
	 */
	unlink: oc
		.route({
			method: "DELETE",
			path: "/repositories/{id}/unlink/{serviceId}",
			summary: "Unlink repository from service",
			tags: ["repositories"],
		})
		.input(z.object({ id: z.string().uuid(), serviceId: z.string().uuid() }))
		.output(z.void()),

	/**
	 * What removing a project would hide and stop
	 * GET /repositories/:id/removal
	 */
	removal: oc
		.route({
			method: "GET",
			path: "/repositories/{id}/removal",
			summary: "What removing a project hides and stops",
			tags: ["repositories"],
		})
		.input(IdParamSchema)
		.output(ProjectRemovalSchema),

	/**
	 * Hide a project with its threads and schedules; adding its folder again brings them back
	 * DELETE /repositories/:id
	 */
	delete: oc
		.route({
			method: "DELETE",
			path: "/repositories/{id}",
			summary:
				"Remove a project (hidden, never deleted from disk or its git host)",
			tags: ["repositories"],
		})
		.input(RemoveProjectSchema)
		.output(z.object({ stopped: z.number().int().nonnegative() }))
		.errors({
			CONFLICT: {
				data: z.object({
					reason: z.literal("running"),
					running: z.number().int().nonnegative(),
				}),
				message: "Running threads must stop first",
			},
		}),

	/**
	 * Scripts a project's folder declares, read only; nothing runs them (#1024)
	 * GET /repositories/:id/scripts
	 */
	scripts: oc
		.route({
			method: "GET",
			path: "/repositories/{id}/scripts",
			summary:
				"List the package scripts, make targets and just recipes a project declares",
			tags: ["repositories"],
		})
		.input(IdParamSchema)
		.output(ProjectScriptsSchema),

	/**
	 * Store a script on a project, owner only (#1176); answers the project's scripts
	 * POST /repositories/:id/scripts
	 */
	addScript: oc
		.route({
			method: "POST",
			path: "/repositories/{id}/scripts",
			summary: "Add a script to a project",
			tags: ["repositories"],
		})
		.input(AddProjectScriptSchema)
		.output(ProjectScriptsSchema),

	/**
	 * Change a stored script's name or command, owner only (#1176)
	 * PATCH /repositories/:id/scripts/:scriptId
	 */
	updateScript: oc
		.route({
			method: "PATCH",
			path: "/repositories/{id}/scripts/{scriptId}",
			summary: "Change a project's stored script",
			tags: ["repositories"],
		})
		.input(UpdateProjectScriptSchema)
		.output(ProjectScriptsSchema),

	/**
	 * Remove a stored script, owner only (#1176)
	 * DELETE /repositories/:id/scripts/:scriptId
	 */
	removeScript: oc
		.route({
			method: "DELETE",
			path: "/repositories/{id}/scripts/{scriptId}",
			summary: "Remove a project's stored script",
			tags: ["repositories"],
		})
		.input(RemoveProjectScriptSchema)
		.output(ProjectScriptsSchema),
};

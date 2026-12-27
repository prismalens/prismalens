// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { repositoriesContract } from "@prismalens/wire";
import type { ProjectScriptInput, Repository } from "@prismalens/wire/schemas";
import type { Request, Response } from "express";
import { settingsFor } from "../../agents/harness/run-worktree.js";
import { isHostOwner, requireHostOwner } from "../../host/access/host.js";
import { requireOperate, requireOwner } from "../../host/access/owner.js";
import { implement } from "../../shared/utils/implement.js";
import type { Repository as PrismaRepository } from "../../store/index.js";
import { sendImage } from "../../threads/images/images.controller.js";
import { contract, type HttpFace, plain } from "../../transport/http/route.js";
import { uuid } from "../../transport/http/uuid.js";
import { browseFolders } from "./folder-browser.js";
import {
	type DialogDeps,
	folderDialogTool,
	pickNativeFolder,
	systemDialogDeps,
} from "./native-folder-dialog.js";
import { placeOf } from "./project-place.js";
import { projectScripts } from "./project-scripts.js";
import { pictureOf, readSign } from "./project-sign.js";
import type { RepositoriesService } from "./repositories.service.js";
import type { RepositoryIconService } from "./repository-icon.service.js";
import { serializeRepository } from "./serialize-repository.js";

const scriptOf = ({
	name,
	command,
	windows,
	folder,
	moments,
}: ProjectScriptInput): ProjectScriptInput => ({
	name,
	command,
	...(windows ? { windows } : {}),
	...(folder?.memberId || folder?.path ? { folder } : {}),
	...(moments?.length ? { moments } : {}),
});

const SCRIPTS_OWNER = "Only the owner adds project scripts.";
/** A paired device may set up a project's code; one paired to view only may not. */
const SOURCE_VIEW_ONLY =
	"This device can view and answer, not change projects.";

export class RepositoriesController {
	static readonly http: HttpFace<RepositoriesController> = {
		routes: {
			icon: plain("GET", "/repositories/:id/icon", (req, res) => [
				uuid(req.params.id),
				res,
			]),
			picture: plain("GET", "/repositories/:id/picture", (req, res) => [
				uuid(req.params.id),
				res,
			]),
			repositories: contract,
		},
	};

	/** The OS dialog runner; a test replaces it so no window opens. */
	dialogDeps: DialogDeps = systemDialogDeps;

	constructor(
		private readonly repositoriesService: RepositoriesService,
		private readonly icons: RepositoryIconService,
	) {}

	private serialize(repo: PrismaRepository): Promise<Repository> {
		return serializeRepository(
			repo,
			(r) => this.repositoriesService.credentialFor(r),
			(r) => this.icons.view(r),
		);
	}

	/** `GET /repositories/{id}/icon`: the repo's own icon file, never any other path (#1024 E). */
	async icon(id: string, res: Response): Promise<void> {
		const found = await this.icons.file(id);
		if (!found) {
			res.status(404).end();
			return;
		}
		sendImage(res, found.bytes, found.type, 3600);
	}

	/** `GET /repositories/{id}/picture`: the picture a person chose for its sign. */
	async picture(id: string, res: Response): Promise<void> {
		const repo = await this.repositoriesService.findById(id);
		const found = repo && pictureOf(readSign(repo.overrides).picture);
		if (!found) {
			res.status(404).end();
			return;
		}
		sendImage(res, found.bytes, found.type, 31_536_000);
	}

	repositories() {
		return {
			// POST /repositories/source - Folder or URL from the service form
			addSource: implement(repositoriesContract.addSource).handler(
				async ({ input, context }) => {
					requireOperate(context.request, SOURCE_VIEW_ONLY);
					const repo = await this.repositoriesService.addSource(input);
					return this.serialize(repo);
				},
			),

			// POST /fs/folders - The host's folders, for the Add project browser
			browseFolders: implement(repositoriesContract.browseFolders).handler(
				async ({ input, context }) => {
					requireOwner(context.request);
					const got = await browseFolders(input.path);
					return got.ok
						? { ...got, place: await placeOf(got.root ?? got.path) }
						: got;
				},
			),

			// POST /fs/pick-folder/available - Whether the host's folder dialog can open for this client
			pickFolderAvailable: implement(
				repositoriesContract.pickFolderAvailable,
			).handler(async ({ context }) => ({
				available:
					isHostOwner(context.request) &&
					(await folderDialogTool(this.dialogDeps)) !== null,
			})),

			// POST /fs/pick-folder - Open the host's folder dialog and answer the pick
			pickFolder: implement(repositoriesContract.pickFolder).handler(
				async ({ context }) => {
					requireHostOwner(context.request);
					return pickNativeFolder(this.dialogDeps);
				},
			),

			// POST /repositories/:id/git - Start git in a plain folder project
			startGit: implement(repositoriesContract.startGit).handler(
				async ({ input, context }) => {
					requireOwner(context.request);
					return this.serialize(
						await this.repositoriesService.startGit(input.id),
					);
				},
			),

			// PATCH /repositories/:id/credential - Pin a saved token, or Auto
			setCredential: implement(repositoriesContract.setCredential).handler(
				async ({ input, context }) => {
					requireOperate(context.request, SOURCE_VIEW_ONLY);
					const repo = await this.repositoriesService.setCredential(
						input.id,
						input.connectionId,
					);
					return this.serialize(repo);
				},
			),

			// GET /repositories - List all repositories
			list: implement(repositoriesContract.list).handler(async ({ input }) => {
				const { data, total } = await this.repositoriesService.findAll({
					connectionId: input.connectionId,
					search: input.search,
					limit: input.limit,
					offset: input.offset,
				});
				return {
					data: await Promise.all(data.map((r) => this.serialize(r))),
					total,
				};
			}),

			// GET /repositories/:id - Get repository by ID
			get: implement(repositoriesContract.get).handler(async ({ input }) => {
				const repo = await this.repositoriesService.findById(input.id);
				if (!repo) {
					throw new ORPCError("NOT_FOUND", {
						message: "Repository not found",
					});
				}
				return this.serialize(repo);
			}),

			runBase: implement(repositoriesContract.runBase).handler(
				async ({ input }) => {
					const base = await this.repositoriesService.runBase(input.id);
					if (!base)
						throw new ORPCError("NOT_FOUND", {
							message: "Repository not found",
						});
					return base;
				},
			),

			removal: implement(repositoriesContract.removal).handler(
				async ({ input }) => this.repositoriesService.removal(input.id),
			),

			// DELETE /repositories/:id - Hide the project; running threads stop first
			delete: implement(repositoriesContract.delete).handler(
				async ({ input, context }) => {
					requireOperate(context.request, SOURCE_VIEW_ONLY);
					return this.repositoriesService.remove(input.id, {
						stopRunning: input.stopRunning,
					});
				},
			),

			// GET /repositories/:id/scripts - Stored scripts, then a folder's declared ones; a git URL has no folder here
			scripts: implement(repositoriesContract.scripts).handler(
				async ({ input }) => {
					const repo = await this.repositoriesService.findById(input.id);
					if (!repo)
						throw new ORPCError("NOT_FOUND", {
							message: "Repository not found",
						});
					return { scripts: await projectScripts(repo, settingsFor(null)) };
				},
			),

			// POST /repositories/:id/scripts - Store a script on the project
			addScript: implement(repositoriesContract.addScript).handler(
				async ({ input, context }) => {
					requireOwner(context.request, SCRIPTS_OWNER);
					return {
						scripts: await this.repositoriesService.editScripts(input.id, {
							op: "add",
							...scriptOf(input),
						}),
					};
				},
			),

			// PATCH /repositories/:id/scripts/:scriptId - Change a stored script
			updateScript: implement(repositoriesContract.updateScript).handler(
				async ({ input, context }) => {
					requireOwner(context.request, SCRIPTS_OWNER);
					return {
						scripts: await this.repositoriesService.editScripts(input.id, {
							op: "update",
							scriptId: input.scriptId,
							...scriptOf(input),
							...(input.to === undefined ? {} : { to: input.to }),
						}),
					};
				},
			),

			// DELETE /repositories/:id/scripts/:scriptId - Remove a stored script
			removeScript: implement(repositoriesContract.removeScript).handler(
				async ({ input, context }) => {
					requireOwner(context.request, SCRIPTS_OWNER);
					return this.repositoriesService.removeScript(
						input.id,
						input.scriptId,
					);
				},
			),

			// POST /repositories/:id/scripts/restore - Put a removed script back
			restoreScript: implement(repositoriesContract.restoreScript).handler(
				async ({ input, context }) => {
					requireOwner(context.request, SCRIPTS_OWNER);
					return {
						scripts: await this.repositoriesService.restoreScript(
							input.id,
							input.undo,
						),
					};
				},
			),
		};
	}
}

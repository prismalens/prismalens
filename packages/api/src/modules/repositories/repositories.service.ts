// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ORPCError } from "@orpc/server";
import {
	type AddRepositorySourceInput,
	type GitCredentialDisplay,
	LIVE_WORKFLOW_STATUSES,
	type ProjectRemoval,
	type ProjectScript,
	type RunBase,
	WorkInSchema,
} from "@prismalens/contracts";
import type { Repository, ServiceRepository } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import {
	type GitCredential,
	repoLabel,
	shownRepoName,
} from "../../core/harness/git-credential.js";
import { registeringMirror } from "../../core/harness/mirror-location.js";
import {
	classifySource,
	displayNameFor,
	NoHeadError,
	PlainFolderError,
	RepoSourceService,
} from "../../core/harness/repo-source.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { TelemetryService } from "../../core/telemetry/telemetry.service.js";
import { checkoutWorktrees } from "../../infrastructure/dispatch/checkout-lease.js";
import {
	CanonicalBusy,
	canonical,
	FOLDER_BUSY,
	FOLDER_TX,
	holdConversion,
	leaseNear,
	liveIn,
} from "../../infrastructure/dispatch/folder-lock.js";
import { supported } from "../integrations/git-access.js";
import {
	GitCredentialService,
	pickOf,
} from "../integrations/git-credential.service.js";
import { ThreadLifecycleService } from "../threads/thread-lifecycle.service.js";
import { isGrouped } from "../threads/thread-roots.js";
import type { LinkRepositoryDto } from "./dto/index.js";
import {
	projectScripts,
	type ScriptEdit,
	writeScripts,
} from "./project-scripts.js";
import { StartGitRefused, startGit } from "./start-git.js";

const LIVE = [...LIVE_WORKFLOW_STATUSES] as string[];

export type { Repository, ServiceRepository };

interface SyncFields {
	syncBranch: string | null;
	syncHead: string | null;
	syncError: string | null;
	defaultBranch?: string;
}

function parseMetadata(metadata: string | null): Record<string, unknown> {
	if (!metadata) return {};
	try {
		const value: unknown = JSON.parse(metadata);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

@Injectable()
export class RepositoriesService {
	private readonly logger = new Logger(RepositoriesService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly repoSource: RepoSourceService,
		private readonly gitCredentials: GitCredentialService,
		private readonly telemetry: TelemetryService,
		private readonly moduleRef?: ModuleRef,
	) {}

	async addSource(input: AddRepositorySourceInput): Promise<Repository> {
		const serviceId = input.serviceId;
		if (serviceId) {
			const service = await this.prisma.service.findUnique({
				where: { id: serviceId },
				select: { id: true },
			});
			if (!service) throw new NotFoundException("Service not found");
		}

		let classified: ReturnType<typeof classifySource>;
		try {
			classified = classifySource(input.source);
		} catch (err) {
			throw new BadRequestException((err as Error).message);
		}
		const register = () => this.registerSource(input, classified);
		return classified.kind === "url" ? registeringMirror(register) : register();
	}

	private async registerSource(
		input: AddRepositorySourceInput,
		classified: ReturnType<typeof classifySource>,
	): Promise<Repository> {
		const serviceId = input.serviceId;
		let { kind, source } = classified;
		// A folder is saved as the disk names it, so an alias is the same project (#1020).
		if (kind === "folder")
			try {
				source = (await canonical(source)) ?? source;
			} catch (e) {
				if (e instanceof CanonicalBusy)
					throw new BadRequestException(e.message);
				throw e;
			}
		let subPath = input.subPath ?? null;

		const existing =
			kind === "url"
				? await this.prisma.withRemoved.repository.findFirst({
						where: { url: source },
					})
				: null;

		let sync: SyncFields;
		let plain = false;
		// Only a folder seen on disk clears its folder-gone mark.
		let seen = true;
		if (kind === "folder") {
			sync = { syncBranch: null, syncHead: null, syncError: null };
			try {
				const check = await this.repoSource.checkFolder(source);
				source = check.root;
				subPath = [check.prefix, subPath].filter(Boolean).join("/") || null;
				Object.assign(sync, { syncBranch: check.branch, syncHead: check.head });
			} catch (err) {
				if (err instanceof PlainFolderError) plain = true;
				else sync.syncError = (err as Error).message;
				if (!(err instanceof PlainFolderError || err instanceof NoHeadError))
					seen = false;
				if (err instanceof NoHeadError) {
					source = err.root;
					subPath = [err.prefix, subPath].filter(Boolean).join("/") || null;
				}
			}
		} else {
			sync = await this.validateUrl(
				source,
				existing?.connectionId ?? null,
				pickOf(existing?.metadata),
			);
			if (sync.syncError && supported(source))
				throw new BadRequestException(sync.syncError);
		}

		// A plain folder's runs work in the folder itself, so a sub-path would be ignored (#1020).
		if (plain && input.subPath)
			throw new BadRequestException(
				"A folder with no git takes no sub-path. Add the folder you mean.",
			);
		// A service runs a plain folder unattended, so it needs git first (#1020).
		if (plain && serviceId)
			throw new BadRequestException(
				"This folder has no git. Add it as a project and start git there first.",
			);
		// A service links the top folder and keeps its sub-path on the link; a project is the folder picked.
		const own = serviceId ? null : subPath;
		const fields = {
			sourceKind: kind,
			url: source,
			subPath: own,
			plain,
			...sync,
			syncedAt: clock.date(),
			// Adding a removed project's folder again brings it back with its threads and schedules.
			removedAt: null,
			...(seen ? { missingAt: null } : {}),
		};
		const repository = await this.prisma.withRemoved.$transaction(
			async (tx) => {
				const sameRoot = await tx.repository.findFirst({
					where: { url: source, subPath: own },
				});
				const name = displayNameFor(kind, source);
				const repo = sameRoot
					? await tx.repository.update({
							where: { id: sameRoot.id },
							data: fields,
						})
					: await tx.repository.create({
							data: { ...fields, fullName: own ? `${name}/${own}` : name },
						});
				// A project on its own has no service to link (#1020).
				if (!serviceId) return repo;
				await tx.serviceRepository.updateMany({
					where: { serviceId },
					data: { isPrimary: false },
				});
				const link = await tx.serviceRepository.findFirst({
					where: { serviceId, repositoryId: repo.id, subPath },
				});
				if (link) {
					await tx.serviceRepository.update({
						where: { id: link.id },
						data: { isPrimary: true },
					});
				} else {
					await tx.serviceRepository.create({
						data: {
							serviceId,
							repositoryId: repo.id,
							subPath,
							isPrimary: true,
						},
					});
				}
				return repo;
			},
		);
		this.logger.log(
			`${serviceId ? `Service ${serviceId}` : "Project"} repository → ${kind} ${repoLabel(source)}${sync.syncError ? ` (git: ${sync.syncError})` : ""}`,
		);
		if (!serviceId) return repository;
		// A service only becomes investigable once it has code behind it, so this
		// is where "a service was added" is true. `folder`/`url` is the whole of
		// what is sent — never the path or the repository name.
		await this.telemetry.capture("service_added", {
			source: kind === "folder" ? "local" : "git",
		});
		return repository;
	}

	/** Start git here (#1020): a plain folder project becomes a Repo once its first commit lands. */
	async startGit(id: string): Promise<Repository> {
		const repo = await this.prisma.repository.findUnique({ where: { id } });
		if (!repo) throw new NotFoundException("Repository not found");
		if (!repo.plain || repo.sourceKind !== "folder")
			throw new BadRequestException("Only a plain folder project starts git.");
		// Held first, then checked, released only once the row says Repo: a run in place
		// keeps its folder plain until it ends, and none starts while it changes (#1020).
		const release = holdConversion(repo.url);
		try {
			if (
				await this.prisma.$transaction(
					async (tx) =>
						(await liveIn(tx, repo.url)) || (await leaseNear(tx, repo.url)),
					FOLDER_TX,
				)
			)
				throw new ConflictException(FOLDER_BUSY);
			try {
				await startGit(repo.url);
			} catch (err) {
				if (err instanceof StartGitRefused)
					throw new BadRequestException(err.message);
				throw err;
			}
			const sync: SyncFields = {
				syncBranch: null,
				syncHead: null,
				syncError: null,
			};
			try {
				const check = await this.repoSource.checkFolder(repo.url);
				Object.assign(sync, { syncBranch: check.branch, syncHead: check.head });
			} catch (err) {
				sync.syncError = (err as Error).message;
			}
			this.logger.log(`Started git in project ${id}`);
			return await this.prisma.repository.update({
				where: { id },
				data: { plain: false, ...sync, syncedAt: clock.date() },
			});
		} finally {
			release();
		}
	}

	/**
	 * Pin a saved git host token to a repository, or set Auto (null), then validate
	 * again so the row never shows a new credential beside an old error (#673).
	 * The pick lives in `metadata`: `connectionId` cascades and is unique per name.
	 */
	async setCredential(
		id: string,
		connectionId: string | null,
	): Promise<Repository> {
		const repo = await this.prisma.repository.findUnique({ where: { id } });
		if (!repo) throw new NotFoundException("Repository not found");
		if (repo.sourceKind !== "url")
			throw new BadRequestException("A folder needs no credential");
		if (
			connectionId &&
			!(await this.gitCredentials.tokenFor(repo.url, connectionId))
		)
			throw new BadRequestException(
				"That connection is not a git host token for this repository's host",
			);
		await this.swapMetadata(id, (m) => {
			const meta = parseMetadata(m);
			if (connectionId) meta.credentialConnectionId = connectionId;
			else delete meta.credentialConnectionId;
			return JSON.stringify(meta);
		});
		this.gitCredentials.invalidate();
		const sync = await this.validateUrl(
			repo.url,
			repo.connectionId,
			connectionId,
		);
		return this.prisma.repository.update({
			where: { id },
			data: { ...sync, syncedAt: clock.date() },
		});
	}

	/** What the credential the resolver picks lets git see: branch and head, or why not. */
	private async validateUrl(
		url: string,
		connectionId: string | null,
		pick: string | null,
	): Promise<SyncFields> {
		const sync: SyncFields = {
			syncBranch: null,
			syncHead: null,
			syncError: null,
		};
		try {
			const { result: check } = await this.gitCredentials.withAccess(
				{ sourceKind: "url", url, connectionId, pick },
				(credential) =>
					this.repoSource.validate({ kind: "url", source: url, credential }),
			);
			Object.assign(sync, {
				syncBranch: check.branch,
				syncHead: check.head,
				...(check.branch ? { defaultBranch: check.branch } : {}),
			});
		} catch (err) {
			sync.syncError = (err as Error).message;
		}
		return sync;
	}

	/** The credential a row would use now, for display. */
	credentialFor(repo: {
		sourceKind: string;
		url: string;
		connectionId: string | null;
		metadata: string | null;
	}): Promise<GitCredentialDisplay> {
		return this.gitCredentials.preview({
			sourceKind: repo.sourceKind === "folder" ? "folder" : "url",
			url: repo.url,
			connectionId: repo.connectionId,
			pick: pickOf(repo.metadata),
		});
	}

	/**
	 * Count repositories not linked to any service
	 */
	async countUnlinked(): Promise<number> {
		const repos = await this.prisma.repository.findMany({
			include: { services: { select: { id: true }, take: 1 } },
		});
		return repos.filter((r) => r.services.length === 0).length;
	}

	/**
	 * List all repositories with optional filters
	 */
	async findAll(options?: {
		connectionId?: string;
		search?: string;
		limit?: number;
		offset?: number;
	}): Promise<{ data: Repository[]; total: number }> {
		const where: Record<string, unknown> = {
			...(options?.connectionId && { connectionId: options.connectionId }),
		};

		if (options?.search) {
			where.OR = [
				// SQLite takes no `mode`; its LIKE ignores ASCII case already.
				{ fullName: { contains: options.search } },
				{ description: { contains: options.search } },
			];
		}

		const [data, total] = await this.prisma.$transaction([
			this.prisma.repository.findMany({
				where,
				include: { services: true },
				orderBy: { fullName: "asc" },
				take: options?.limit,
				skip: options?.offset,
			}),
			this.prisma.repository.count({ where }),
		]);

		return { data, total };
	}

	/** What a new thread's copy starts from, by the snapshot's own rule; a URL is not fetched (#1239). */
	async runBase(id: string): Promise<RunBase | null> {
		const repo = await this.prisma.repository.findUnique({
			where: { id },
			include: { members: { select: { path: true, ignored: true } } },
		});
		if (!repo) return null;
		const picked = WorkInSchema.safeParse(repo.workIn).data;
		// The folder itself is no repository, but the ones in it each get a worktree.
		if (repo.plain && isGrouped(repo))
			return {
				workspace: "worktree",
				branch: null,
				head: "",
				worktrees: [],
				...(picked ? { workIn: picked } : {}),
			};
		if (repo.plain) return { workspace: "folder", branch: null, head: "" };
		const kind = repo.sourceKind === "folder" ? "folder" : "url";
		const source = {
			kind,
			source: repo.url,
			defaultBranch: repo.defaultBranch,
		} as const;
		const base =
			kind === "folder"
				? await this.repoSource.runBase(source).catch(() => null)
				: await this.repoSource.runBase(source, undefined, {
						fetch: false,
						onMissing: async () =>
							(
								await this.gitCredentials.withAccess(
									{
										sourceKind: "url",
										url: repo.url,
										connectionId: repo.connectionId,
										pick: pickOf(repo.metadata),
									},
									(credential) =>
										this.repoSource.runBase(
											{ ...source, credential },
											undefined,
											{ fetch: false },
										),
								)
							).result,
					});
		const workIn = picked;
		return {
			workspace: "worktree",
			branch: base
				? base.tip.branch
				: kind === "url"
					? repo.defaultBranch
					: repo.syncBranch,
			head: base?.tip.head ?? repo.syncHead ?? "",
			...(kind === "folder"
				? await checkoutWorktrees(repo.url).then(
						(worktrees) => ({ worktrees }),
						() => ({ worktrees: [], worktreesUnread: true }),
					)
				: {}),
			...(workIn ? { workIn } : {}),
		};
	}

	/**
	 * Find repository by ID with linked services
	 */
	async findById(id: string) {
		const repo = await this.prisma.repository.findUnique({
			where: { id },
			include: { services: true },
		});
		return repo?.removedAt ? null : repo;
	}

	/**
	 * Rewrites `metadata` from its current value. The write only lands on the value it was
	 * built from, so a lost race with another metadata writer is recomputed, never overwritten.
	 */
	private async swapMetadata(
		id: string,
		next: (metadata: string | null) => string | null,
	) {
		for (let attempt = 0; attempt < 5; attempt++) {
			const repo = await this.prisma.repository.findUnique({ where: { id } });
			if (!repo) throw new NotFoundException("Repository not found");
			const metadata = next(repo.metadata);
			if (metadata === null) return null;
			const { count } = await this.prisma.repository.updateMany({
				where: { id, metadata: repo.metadata },
				data: { metadata },
			});
			if (count === 1) return { repo, metadata };
		}
		throw new ConflictException(
			"This project changed while saving. Try again.",
		);
	}

	/** One edit to a project's stored scripts; the metadata's other keys are kept. */
	async editScripts(id: string, edit: ScriptEdit): Promise<ProjectScript[]> {
		const saved = await this.swapMetadata(id, (m) => writeScripts(m, edit));
		if (!saved)
			throw edit.op === "add"
				? new BadRequestException("This project holds 50 scripts already")
				: new NotFoundException("Script not found");
		return projectScripts({ ...saved.repo, metadata: saved.metadata });
	}

	/**
	 * Link a repository to a service
	 */
	async linkToService(
		repositoryId: string,
		dto: LinkRepositoryDto,
	): Promise<ServiceRepository> {
		const repo = await this.prisma.repository.findUnique({
			where: { id: repositoryId },
		});
		if (!repo) throw new NotFoundException("Repository not found");
		if (repo.plain)
			throw new BadRequestException(
				"This folder has no git. Start git here first.",
			);

		return this.prisma.serviceRepository.create({
			data: {
				serviceId: dto.serviceId,
				repositoryId,
				// A subfolder project's service runs in the same subfolder (#1020).
				subPath: dto.subPath ?? repo.subPath ?? null,
				isPrimary: dto.isPrimary ?? true,
			},
		});
	}

	/**
	 * Unlink a repository from a service
	 */
	async unlinkFromService(
		repositoryId: string,
		serviceId: string,
	): Promise<void> {
		await this.prisma.serviceRepository.deleteMany({
			where: { repositoryId, serviceId },
		});
	}

	/** What Remove would stop and hide (spec-project-removal row 1). */
	async removal(id: string): Promise<ProjectRemoval> {
		const repo = await this.findById(id);
		if (!repo) throw new NotFoundException("Project not found");
		const [threads, running, schedules] = await Promise.all([
			this.prisma.investigation.count({ where: { repositoryId: id } }),
			this.prisma.investigation.count({
				where: { repositoryId: id, status: { in: LIVE } },
			}),
			this.prisma.schedule.count({ where: { repositoryId: id } }),
		]);
		return { threads, running, schedules };
	}

	/**
	 * Hides the project with its threads and schedules; the disk and the git host are untouched.
	 * Running threads stop first, and only with `stopRunning`; one that will not stop removes nothing.
	 */
	async remove(id: string, opts: { stopRunning?: boolean } = {}) {
		const repo = await this.findById(id);
		if (!repo) throw new NotFoundException("Project not found");
		if (repo.services.length > 0)
			throw new ConflictException(
				"This project is linked to a service. Unlink it from the service first.",
			);
		const live = () =>
			this.prisma.investigation.findMany({
				where: { repositoryId: id, status: { in: LIVE } },
				select: { id: true, title: true },
			});
		const running = await live();
		if (running.length && !opts.stopRunning)
			throw new ORPCError("CONFLICT", {
				message: `Removing ${repo.fullName} stops ${running.length} running ${running.length === 1 ? "thread" : "threads"}. Confirm to stop ${running.length === 1 ? "it" : "them"}.`,
				data: { reason: "running", running: running.length },
			});
		const ids = running.map((r) => r.id);
		if (ids.length) {
			const lifecycle = this.moduleRef?.get(ThreadLifecycleService, {
				strict: false,
			});
			if (!lifecycle) throw new Error("Thread lifecycle is not available");
			try {
				await lifecycle.stopRunning(ids);
			} catch (e) {
				const still = await live();
				const names = still.map((r) => `"${r.title ?? "Untitled thread"}"`);
				throw new ORPCError("CONFLICT", {
					message: `Nothing was removed: ${names.join(", ") || "a thread"} did not stop (${(e as Error).message})`,
					data: { reason: "running", running: still.length },
					cause: e,
				});
			}
			await lifecycle.endProcesses(ids);
		}
		// A thread or service link can arrive while the stops run: recheck with the hide, in one transaction.
		await this.prisma.$transaction(async (tx) => {
			const [started, linked] = await Promise.all([
				tx.investigation.count({
					where: { repositoryId: id, status: { in: LIVE } },
				}),
				tx.serviceRepository.count({ where: { repositoryId: id } }),
			]);
			if (linked)
				throw new ConflictException(
					"This project is linked to a service. Unlink it from the service first.",
				);
			if (started)
				throw new ORPCError("CONFLICT", {
					message: `Nothing was removed: a thread started in ${repo.fullName} while removing it. Remove it again to stop it.`,
					data: { reason: "running", running: started },
				});
			await tx.repository.update({
				where: { id },
				data: { removedAt: clock.date() },
			});
		});
		this.logger.log(
			`Removed project ${shownRepoName(repo.sourceKind, repo.fullName)} (${id}); ${ids.length} running stopped`,
		);
		return { stopped: ids.length };
	}
}

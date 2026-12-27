// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleInit,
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
	SAVED_COMMAND_SCRIPTS,
	signToneFor,
	WorkInSchema,
} from "@prismalens/wire";
import {
	type GitCredential,
	repoLabel,
	shownRepoName,
} from "../../agents/harness/git-credential.js";
import { registeringMirror } from "../../agents/harness/mirror-location.js";
import {
	classifySource,
	displayNameFor,
	NoHeadError,
	PlainFolderError,
	RepoSourceService,
} from "../../agents/harness/repo-source.service.js";
import { settingsFor } from "../../agents/harness/run-worktree.js";
import * as clock from "../../host/clock.js";
import { TelemetryService } from "../../host/telemetry/telemetry.service.js";
import { supported } from "../../integrations/api/git-access.js";
import {
	GitCredentialService,
	pickOf,
} from "../../integrations/api/git-credential.service.js";
import { Removed } from "../../shared/utils/removed.js";
import type { Prisma, Repository } from "../../store/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { checkoutWorktrees } from "../../threads/dispatch/checkout-lease.js";
import {
	CanonicalBusy,
	canonical,
	FOLDER_BUSY,
	FOLDER_TX,
	holdConversion,
	leaseNear,
	liveIn,
} from "../../threads/dispatch/folder-lock.js";
import { ThreadLifecycleService } from "../../threads/thread-lifecycle.service.js";
import { isGrouped } from "../../threads/thread-roots.js";
import { RunWorkspacesService } from "../run-workspaces/run-workspaces.service.js";
import { forgetPlace } from "./project-place.js";
import {
	projectScripts,
	type RemovedScript,
	restoreScript,
	type ScriptEdit,
	takenScript,
	writeScripts,
} from "./project-scripts.js";
import { readSign, withSign } from "./project-sign.js";
import { StartGitRefused, startGit } from "./start-git.js";

const CHANGED = "This project changed while saving. Try again.";

const LIVE = [...LIVE_WORKFLOW_STATUSES] as string[];

export type { Repository };

interface Added {
	/** Null: only checked. */
	repository: Repository | null;
	/** Why git couldn't read it; it was saved all the same. */
	syncError: string | null;
}

export class ProjectExists extends Error {
	constructor(readonly project: Repository) {
		super("That is already a project.");
	}
}

export class NoSuchFolder extends Error {
	constructor(readonly folder: string) {
		super(`No folder at ${folder}.`);
	}
}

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

/** Only a path that isn't a folder is missing; one that can't be read says why. */
async function requireFolder(path: string): Promise<void> {
	const at = await stat(path).catch((e: NodeJS.ErrnoException) => {
		if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
		throw new BadRequestException(`Couldn't read ${path}: ${e.message}`);
	});
	if (!at?.isDirectory()) throw new NoSuchFolder(path);
}

async function usedTones(
	db: Pick<Prisma.TransactionClient, "repository">,
): Promise<number[]> {
	const rows = await db.repository.findMany({ select: { overrides: true } });
	return rows.flatMap((r) => readSign(r.overrides).tone ?? []);
}

@Injectable()
export class RepositoriesService implements OnModuleInit {
	private readonly logger = new Logger(RepositoriesService.name);
	private readonly removedScripts = new Removed<{
		projectId: string;
		taken: RemovedScript;
	}>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly repoSource: RepoSourceService,
		private readonly gitCredentials: GitCredentialService,
		private readonly telemetry: TelemetryService,
		private readonly moduleRef?: ModuleRef,
		private readonly workspaces?: RunWorkspacesService,
	) {}

	/** A project from before signs had a tone takes one now, so it never changes with its name. */
	async onModuleInit(): Promise<void> {
		const rows = await this.prisma.repository.findMany({
			select: { id: true, fullName: true, overrides: true },
			orderBy: { createdAt: "asc" },
		});
		const used = rows.flatMap((r) => readSign(r.overrides).tone ?? []);
		for (const r of rows) {
			const sign = readSign(r.overrides);
			if (sign.tone !== undefined) continue;
			const tone = signToneFor(r.fullName, used);
			used.push(tone);
			await this.prisma.repository.updateMany({
				where: { id: r.id, overrides: r.overrides },
				data: { overrides: withSign(r.overrides, { ...sign, tone }) },
			});
		}
	}

	async addSource(input: AddRepositorySourceInput): Promise<Repository> {
		return (await this.add(input)).repository as Repository;
	}

	/**
	 * The dialog's add, for an agent: it answers for a folder that isn't there or a project that
	 * already is, where the dialog saves over them. `write: false` only checks.
	 */
	addNewSource(input: AddRepositorySourceInput, { write = true } = {}) {
		return this.add(input, { write });
	}

	private async add(
		input: AddRepositorySourceInput,
		onlyNew?: { write: boolean },
	): Promise<Added> {
		let classified: ReturnType<typeof classifySource>;
		try {
			classified = classifySource(input.source);
		} catch (err) {
			throw new BadRequestException((err as Error).message);
		}
		const register = () => this.registerSource(input, classified, onlyNew);
		return classified.kind === "url" ? registeringMirror(register) : register();
	}

	private async registerSource(
		input: AddRepositorySourceInput,
		classified: ReturnType<typeof classifySource>,
		onlyNew?: { write: boolean },
	): Promise<Added> {
		let { kind, source } = classified;
		if (onlyNew && kind === "folder") await requireFolder(source);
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

		// Before the address is tried: one that is a project is that, reachable or not now.
		if (onlyNew && existing) {
			// One address may be several projects, by sub-path: the one asked for is looked up by both.
			const same = await this.prisma.repository.findFirst({
				where: { url: source, subPath },
			});
			if (same) throw new ProjectExists(same);
		}
		const dryRun = onlyNew?.write === false;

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
				dryRun,
			);
			// The dialog saves an unreadable address on a host it has no sign-in for; an agent is told first.
			if (sync.syncError && (dryRun || supported(source)))
				throw new BadRequestException(sync.syncError);
		}

		// A plain folder's runs work in the folder itself, so a sub-path would be ignored (#1020).
		if (plain && input.subPath)
			throw new BadRequestException(
				"A folder with no git takes no sub-path. Add the folder you mean.",
			);
		const own = subPath;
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
				if (onlyNew && sameRoot && !sameRoot.removedAt)
					throw new ProjectExists(sameRoot);
				if (onlyNew && !onlyNew.write) return null;
				const name = displayNameFor(kind, source);
				const fullName = own ? `${name}/${own}` : name;
				const repo = sameRoot
					? await tx.repository.update({
							where: { id: sameRoot.id },
							data: fields,
						})
					: await tx.repository.create({
							data: {
								...fields,
								fullName,
								overrides: withSign(null, {
									tone: signToneFor(fullName, await usedTones(tx)),
								}),
							},
						});
				return repo;
			},
		);
		if (repository)
			this.logger.log(
				`Project repository → ${kind} ${repoLabel(source)}${sync.syncError ? ` (git: ${sync.syncError})` : ""}`,
			);
		return { repository, syncError: sync.syncError };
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
			forgetPlace(repo.url);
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
		copyNothing = false,
	): Promise<SyncFields> {
		const sync: SyncFields = {
			syncBranch: null,
			syncHead: null,
			syncError: null,
		};
		try {
			const { result: check } = await this.gitCredentials.withAccess(
				{ sourceKind: "url", url, connectionId, pick },
				async (credential) => {
					const src = { kind: "url" as const, source: url, credential };
					if (!copyNothing) return this.repoSource.validate(src);
					await this.repoSource.reach(src);
					return { branch: null, head: "" };
				},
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
	 * List all repositories with optional filters
	 */
	async findAll(options?: {
		connectionId?: string;
		search?: string;
		limit?: number;
		offset?: number;
	}) {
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
				orderBy: { fullName: "asc" },
				include: { members: { select: { path: true, ignored: true } } },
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
				? await this.repoSource
						.runBase(source, undefined, { fetch: false })
						.catch(() => null)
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
			...(base?.base ? { base: base.base } : {}),
			...(kind === "folder"
				? await checkoutWorktrees(repo.url).then(
						(worktrees) => ({ worktrees }),
						() => ({ worktrees: [], worktreesUnread: true }),
					)
				: {}),
			...(workIn ? { workIn } : {}),
		};
	}

	async findById(id: string) {
		const repo = await this.prisma.repository.findUnique({ where: { id } });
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
		throw new ConflictException(CHANGED);
	}

	/** One edit to a project's scripts, its Setup and Cleanup commands included; every other value is kept. */
	async editScripts(id: string, edit: ScriptEdit): Promise<ProjectScript[]> {
		const { scripts } = await this.swapScripts(id, (repo) =>
			this.edited(repo, edit),
		);
		return scripts;
	}

	/** Removes a script, keeping what it took so `restoreScript` can put it back. */
	async removeScript(
		id: string,
		scriptId: string,
	): Promise<{ scripts: ProjectScript[]; undo: string }> {
		const { scripts, before } = await this.swapScripts(id, (repo) =>
			this.edited(repo, { op: "remove", scriptId }),
		);
		const taken = takenScript(before, scriptId);
		if (!taken) throw new NotFoundException("Script not found");
		return {
			scripts,
			undo: this.removedScripts.keep({ projectId: id, taken }),
		};
	}

	async restoreScript(id: string, undo: string): Promise<ProjectScript[]> {
		const { scripts } = await this.removedScripts.restore(
			undo,
			({ taken }) =>
				this.swapScripts(id, (repo) => {
					const next = restoreScript(repo, taken);
					if (next) return next;
					const { name } =
						"command" in taken
							? SAVED_COMMAND_SCRIPTS[taken.command]
							: taken.script;
					throw new ConflictException(
						`${name} was set again since. Remove it first.`,
					);
				}),
			(removed) => removed.projectId === id,
		);
		return scripts;
	}

	private edited(repo: Repository, edit: ScriptEdit) {
		const next = writeScripts(repo, edit);
		if (next) return next;
		throw new NotFoundException("Script not found");
	}

	/** Writes what `change` makes of the project's scripts, computed again after a lost race. */
	private async swapScripts(
		id: string,
		change: (repo: Repository) => {
			metadata: string | null;
			overrides: string | null;
		},
	) {
		for (let attempt = 0; attempt < 5; attempt++) {
			const repo = await this.prisma.repository.findUnique({ where: { id } });
			if (!repo) throw new NotFoundException("Repository not found");
			const next = change(repo);
			const { count } = await this.prisma.repository.updateMany({
				where: { id, metadata: repo.metadata, overrides: repo.overrides },
				data: { ...next, settingsRevision: { increment: 1 } },
			});
			if (count !== 1) continue;
			// The run path holds the scripts that have a moment.
			await this.workspaces?.refreshProject(id);
			const scripts = await projectScripts(
				{ ...repo, ...next },
				settingsFor(null),
			);
			return { scripts, before: repo };
		}
		throw new ConflictException(CHANGED);
	}

	/** What Remove would stop and hide (spec-project-removal row 1). */
	async removal(id: string): Promise<ProjectRemoval> {
		const repo = await this.findById(id);
		if (!repo) throw new NotFoundException("Project not found");
		const [threads, running, schedules] = await Promise.all([
			this.prisma.thread.count({ where: { repositoryId: id } }),
			this.prisma.thread.count({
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
		const live = () =>
			this.prisma.thread.findMany({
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
		// A thread can start while the stops run: recheck with the hide, in one transaction.
		await this.prisma.$transaction(async (tx) => {
			const started = await tx.thread.count({
				where: { repositoryId: id, status: { in: LIVE } },
			});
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

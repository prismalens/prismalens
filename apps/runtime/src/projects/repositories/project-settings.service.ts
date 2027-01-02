// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import { join } from "node:path";
import { repairWorktrees } from "@prismalens/agent-host";
import {
	type MemberBranches,
	type OpenProjectFolder,
	type ProjectSettingKey,
	type ProjectSettings,
	type ProjectSign,
	type ProjectValues,
	resolveProjectValues,
	type SignChoice,
	ThreadSettingsSchema,
	type UpdateProjectMemberInput,
	type UpdateProjectSettingsInput,
	WorkInSchema,
} from "@prismalens/wire";
import { gitEnv } from "../../agents/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GitSpawnError,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import {
	type FolderCheck,
	NoHeadError,
	PlainFolderError,
	type RepoSourceService,
} from "../../agents/harness/repo-source.service.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { readPreview } from "../../host/previews/preview-state.js";
import { HttpError } from "../../shared/utils/http-error.js";
import type { Prisma, ProjectMember, Repository } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	CanonicalBusy,
	canonical,
} from "../../threads/dispatch/folder-lock.js";
import { isGrouped, lastRootIds } from "../../threads/thread-roots.js";
import {
	readMemberOverride,
	readProjectOverride,
	savedValues,
	unreadableInMember,
	unreadableInProject,
} from "../run-workspaces/project-overrides.js";
import type { RunWorkspacesService } from "../run-workspaces/run-workspaces.service.js";
import {
	below,
	destinationFor,
	type FolderScan,
	gitFolder,
	scanFolder,
	strayWorktrees,
} from "./project-folders.js";
import { forgetPlace, placeOf } from "./project-place.js";
import { unreadableScripts } from "./project-scripts.js";
import {
	chosen,
	pictureOf,
	readSign,
	signView,
	withSign,
} from "./project-sign.js";
import type { RepositoryIconService } from "./repository-icon.service.js";

type View = Omit<ProjectSettings, "canEdit">;
type Tx = Prisma.TransactionClient;
type Project = Repository & { members: ProjectMember[] };

const STALE =
	"These settings changed somewhere else. Look at them again, then make your change.";

const asJson = (values: object) =>
	Object.keys(values).length ? JSON.stringify(values) : null;

/** The saved JSON with the reset keys dropped and the set ones written; the rest stays as saved, readable or not. */
function edited(
	saved: string | null,
	set: object = {},
	reset: readonly string[] = [],
): string | null {
	const next = savedValues(saved);
	for (const key of reset) delete next[key];
	for (const [key, value] of Object.entries(set))
		if (value !== undefined) next[key] = value;
	return asJson(next);
}

/** A project's own settings, the repositories in its folder, and where that folder is. */
/** How long one scan spends checking the folders of the repositories it already has. */
const MEMBERS_MS = 3000;

export class ProjectSettingsService {
	private readonly logger = new Logger(ProjectSettingsService.name);
	private readonly scans = new Map<string, Promise<View>>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly workspaces: RunWorkspacesService,
		private readonly repoSource: RepoSourceService,
		private readonly icons: RepositoryIconService,
	) {}

	async get(id: string): Promise<View> {
		return this.view(await this.project(id));
	}

	/** Local branches, newest commit first, and uncommitted work; refuses a folder git can't read. */
	async branches(id: string, memberId: string): Promise<MemberBranches> {
		const member = (await this.project(id)).members.find(
			(m) => m.id === memberId,
		);
		if (!member) throw new HttpError(404, "No such repository here.");
		const git = (args: string[]) =>
			spawnGit(args, {
				cwd: member.path,
				env: gitEnv({ source: "machine" }),
				timeoutMs: GIT_PROBE_TIMEOUT_MS,
			}).then((o) => o.stdout.trimEnd());
		const [current, list, status] = await Promise.all([
			// Exit 1 is a detached HEAD.
			git(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch((error) => {
				if (error instanceof GitSpawnError && error.exitCode === 1) return "";
				throw error;
			}),
			git([
				"for-each-ref",
				"--sort=-committerdate",
				"--count=200",
				"--format=%(refname:short)",
				"refs/heads",
			]),
			git(["status", "--porcelain=v1", "--untracked-files=normal"]),
		]).catch((error) => {
			this.logger.warn(`Branches of ${memberId} can't be read: ${error}`);
			throw new HttpError(422, "Git couldn't read this repository.");
		});
		const lines = status ? status.split(/\r?\n/) : [];
		return {
			current: current || null,
			branches: list ? list.split(/\r?\n/) : [],
			changes: {
				staged: lines.filter((l) => !l.startsWith("??") && l[0] !== " ").length,
				unstaged: lines.filter((l) => !l.startsWith("??") && l[1] !== " ")
					.length,
				untracked: lines.filter((l) => l.startsWith("??")).length,
			},
		};
	}

	/** One edit; a revision that is no longer the latest changes nothing. */
	async update(input: UpdateProjectSettingsInput): Promise<View> {
		const { workIn, ...set } = input.set ?? {};
		const reset = input.reset ?? [];
		await this.workspaces.rememberLocations(set.location);
		await this.change(input.id, input.revision, async (tx, project) => {
			await tx.repository.update({
				where: { id: input.id },
				data: {
					overrides: edited(project.overrides, set, reset),
					...(workIn
						? { workIn }
						: reset.includes("workIn")
							? { workIn: null }
							: {}),
				},
			});
		});
		return this.get(input.id);
	}

	async updateMember(input: UpdateProjectMemberInput): Promise<View> {
		await this.change(input.id, input.revision, async (tx, project) => {
			const member = memberOf(project, input.memberId);
			await tx.projectMember.update({
				where: { id: member.id },
				data: {
					overrides: edited(member.overrides, input.set, input.reset),
					...(input.ignored === undefined ? {} : { ignored: input.ignored }),
				},
			});
		});
		return this.get(input.id);
	}

	/**
	 * Looks for repositories in the project's folder now. New ones join; one not seen stays, since
	 * a scan can stop part way, and is marked missing only when its own folder is gone.
	 */
	scan(id: string): Promise<View> {
		const running = this.scans.get(id);
		if (running) return running;
		const scan = this.runScan(id).finally(() => this.scans.delete(id));
		this.scans.set(id, scan);
		return scan;
	}

	private async runScan(id: string): Promise<View> {
		const project = await this.project(id);
		if (project.sourceKind !== "folder") return this.view(project);
		const scan = await scanFolder(project.url);
		const gone =
			scan.root === "unknown" ? null : await this.goneMembers(project.members);
		// A repository left unchecked may be gone: the answer is then partial.
		const checked = !gone || gone.size === project.members.length;
		await this.saveScan(id, project.url, scan, gone);
		// Finishes a repair Locate could not, or one cut short by a restart.
		if (!project.plain && scan.root === "here")
			await this.repairWorktrees(project.url).catch((e: Error) =>
				this.logger.warn(
					`Could not repair project ${id}'s worktrees: ${e.message}`,
				),
			);
		return this.view(await this.project(id), !scan.complete || !checked);
	}

	/** Each member's folder: true when it is gone, false when there; one that can't be read is left out. */
	private async goneMembers(
		members: readonly ProjectMember[],
	): Promise<Map<string, boolean>> {
		const gone = new Map<string, boolean>();
		// One budget for every member, so stalled drives cannot add up.
		const deadline = clock.now() + MEMBERS_MS;
		for (const m of members) {
			const left = deadline - clock.now();
			if (left <= 0) break;
			const { kind } = await gitFolder(m.path, left);
			if (kind !== "unknown")
				gone.set(m.id, kind === "gone" || kind === "none");
		}
		return gone;
	}

	private async saveScan(
		id: string,
		url: string,
		scan: FolderScan,
		gone: Map<string, boolean> | null,
	): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const now = await tx.repository.findUnique({
				where: { id },
				include: { members: true },
			});
			// Located elsewhere while the scan ran: what it read is another folder's.
			if (!now || now.url !== url) return;
			const missing = scan.root === "gone";
			if (scan.root !== "unknown" && missing !== !!now.missingAt)
				await tx.repository.update({
					where: { id },
					data: { missingAt: missing ? clock.date() : null },
				});
			for (const m of now.members) {
				const is = gone?.get(m.id);
				if (is !== undefined && is !== !!m.missingAt)
					await tx.projectMember.update({
						where: { id: m.id },
						data: { missingAt: is ? clock.date() : null },
					});
			}
			const known = new Set(now.members.map((m) => m.gitDir));
			const taken = now.members.map((m) => m.destination);
			let position = nextPosition(now.members);
			for (const f of [...scan.found].sort((a, b) =>
				a.path.localeCompare(b.path),
			)) {
				if (known.has(f.gitDir)) continue;
				known.add(f.gitDir);
				const destination = destinationFor(below(url, f.path), f.path, taken);
				taken.push(destination);
				await tx.projectMember.create({
					data: { repositoryId: id, ...f, destination, position: position++ },
				});
			}
		});
	}

	/** A repository from anywhere on this computer joins the project; one already here comes back if ignored. */
	async addMember(id: string, path: string): Promise<View> {
		const project = await this.project(id);
		if (project.sourceKind !== "folder")
			throw new HttpError(
				400,
				"A project from a git URL is that one repository.",
			);
		const found = await this.repositoryAt(path);
		if (below(found.path, project.url))
			throw new HttpError(
				400,
				`${found.path} holds this project's own folder.`,
			);
		await this.change(id, null, async (tx, now) => {
			const same = now.members.find((m) => m.gitDir === found.gitDir);
			if (same && !same.ignored)
				throw new HttpError(
					409,
					`This repository is already here, at ${same.path}.`,
				);
			if (same) {
				await tx.projectMember.update({
					where: { id: same.id },
					data: { ignored: false },
				});
				return;
			}
			await tx.projectMember.create({
				data: {
					repositoryId: id,
					...found,
					destination: destinationFor(
						below(now.url, found.path),
						found.path,
						now.members.map((m) => m.destination),
					),
					position: nextPosition(now.members),
					added: true,
				},
			});
		});
		return this.get(id);
	}

	/** Takes out an added or a missing repository. One in the project's folder would only be found again. */
	async removeMember(
		id: string,
		memberId: string,
		revision: number,
	): Promise<View> {
		await this.change(id, revision, async (tx, project) => {
			const member = memberOf(project, memberId);
			if (!member.added && !member.missingAt)
				throw new HttpError(
					400,
					"This repository is in the project's folder. Ignore it instead.",
				);
			await tx.projectMember.delete({ where: { id: memberId } });
		});
		return this.get(id);
	}

	/** Points the project, or one repository in it, at where its missing folder is now; ids and settings stay. */
	async locate(id: string, path: string, memberId?: string): Promise<View> {
		if (memberId) await this.locateMember(id, memberId, path);
		else await this.locateProject(id, path);
		return this.scan(id);
	}

	private async locateMember(
		id: string,
		memberId: string,
		path: string,
	): Promise<void> {
		const { path: old } = memberOf(await this.project(id), memberId);
		await stillMissing(old);
		const found = await this.repositoryAt(path);
		await this.change(id, null, async (tx, project) => {
			if (memberOf(project, memberId).path !== old)
				throw new HttpError(409, STALE);
			const same = project.members.find(
				(m) => m.id !== memberId && m.gitDir === found.gitDir,
			);
			// A scan may have found the moved folder first; the one with the history keeps its place.
			if (same && (same.added || same.ignored || same.overrides))
				throw new HttpError(
					409,
					`This repository is already here, at ${same.path}.`,
				);
			if (same) await tx.projectMember.delete({ where: { id: same.id } });
			await tx.projectMember.update({
				where: { id: memberId },
				data: {
					...found,
					missingAt: null,
					added: below(project.url, found.path) === null,
				},
			});
		});
	}

	private async locateProject(id: string, path: string): Promise<void> {
		const project = await this.project(id);
		if (project.sourceKind !== "folder")
			throw new HttpError(400, "A git URL has no folder to locate.");
		await stillMissing(project.url);
		const real = await named(path);
		const check = await this.check(real);
		if (!check && !project.plain)
			throw new HttpError(
				400,
				`${real} has no git, and this project is a repository. Choose its repository.`,
			);
		const url = check?.root ?? real;
		const subPath = check?.prefix || (await keptSubPath(url, project.subPath));
		const other = await this.prisma.withRemoved.repository.findFirst({
			where: { url, subPath, id: { not: id } },
			select: { fullName: true },
		});
		if (other)
			throw new HttpError(
				409,
				`${real} is already the project ${other.fullName}.`,
			);
		const moved: { id: string; path: string; gitDir: string | null }[] = [];
		for (const m of project.members) {
			const rel = below(project.url, m.path);
			if (rel === null) continue;
			const at = rel ? join(url, ...rel.split("/")) : url;
			const folder = await gitFolder(at);
			moved.push({
				id: m.id,
				path: at,
				gitDir: "gitDir" in folder ? folder.gitDir : null,
			});
		}
		await this.change(id, null, async (tx, now) => {
			if (now.url !== project.url) throw new HttpError(409, STALE);
			for (const m of moved)
				await tx.projectMember.updateMany({
					where: { id: m.id },
					data: {
						path: m.path,
						...(m.gitDir ? { gitDir: m.gitDir, missingAt: null } : {}),
					},
				});
			await tx.repository.update({
				where: { id },
				data: {
					url,
					subPath,
					plain: !check,
					missingAt: null,
					syncBranch: check?.branch ?? null,
					syncHead: check?.head || null,
					syncError: null,
					syncedAt: clock.date(),
				},
			});
		});
		if (!check) return;
		await this.repairWorktrees(url, { from: project.url, to: url }).catch(
			(e: Error) => {
				throw new HttpError(
					500,
					`The project now uses ${url}, but its worktrees could not be repaired: ${e.message.replace(/\s+/g, " ").replace(/[. ]+$/, "")}. PrismaLens tries again each time it reads the project's folder.`,
				);
			},
		);
		forgetPlace(url);
		this.logger.info(`Located project ${id}`);
	}

	/** A moved repository's worktrees still point at its old folder until git rewrites their links. */
	private async repairWorktrees(
		url: string,
		moved?: { from: string; to: string },
	): Promise<void> {
		const self = await gitFolder(url);
		if (!("gitDir" in self)) return;
		const dirs = await strayWorktrees(self.gitDir, moved);
		if (dirs.length) await repairWorktrees(url, dirs);
	}

	async rename(id: string, name: string): Promise<{ name: string }> {
		const project = await this.project(id);
		const other = await this.prisma.withRemoved.repository.findFirst({
			where: {
				connectionId: project.connectionId,
				fullName: name,
				id: { not: id },
			},
			select: { id: true },
		});
		if (other && project.connectionId)
			throw new HttpError(409, "Another project has this name.");
		await this.prisma.repository.update({
			where: { id },
			data: { fullName: name },
		});
		return { name };
	}

	async setSign(id: string, choice: SignChoice): Promise<ProjectSign> {
		if (choice.kind === "picture" && !pictureOf(choice.picture))
			throw new HttpError(
				400,
				"That picture could not be read. Use a PNG, JPEG or WebP.",
			);
		for (let attempt = 0; attempt < 5; attempt++) {
			const project = await this.project(id);
			const overrides = withSign(
				project.overrides,
				chosen(readSign(project.overrides), choice),
			);
			const { count } = await this.prisma.repository.updateMany({
				where: { id, overrides: project.overrides },
				data: { overrides },
			});
			if (count)
				return signView(
					{ ...project, overrides },
					this.icons.view(project).iconUrl,
				).sign;
		}
		throw new HttpError(409, "This project changed while saving. Try again.");
	}

	async openFolder({
		id,
		memberId,
		editor,
	}: OpenProjectFolder): Promise<{ opened: boolean }> {
		const project = await this.project(id);
		const member = project.members.find((m) => m.id === memberId);
		if (memberId && !member) throw new HttpError(404, "Repository not found");
		if (project.sourceKind !== "folder")
			throw new HttpError(400, "A git URL has no folder to open.");
		const folder =
			member?.path ??
			(project.subPath ? join(project.url, project.subPath) : project.url);
		if (!(await isFolder(folder)))
			throw new HttpError(404, `${folder} is not there.`);
		const { opened } = await this.workspaces.openAt(folder, { editor });
		return { opened };
	}

	private async project(id: string): Promise<Project> {
		const row = await this.prisma.repository.findUnique({
			where: { id },
			include: { members: { orderBy: { position: "asc" } } },
		});
		if (!row || row.removedAt) throw new HttpError(404, "Project not found");
		return row;
	}

	/** A change to settings or members under one revision, then the run path reads the new values. */
	private async change(
		id: string,
		revision: number | null,
		work: (tx: Tx, project: Project) => Promise<void>,
	): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const { count } = await tx.repository.updateMany({
				where: {
					id,
					removedAt: null,
					...(revision === null ? {} : { settingsRevision: revision }),
				},
				data: { settingsRevision: { increment: 1 } },
			});
			const project = await tx.repository.findUnique({
				where: { id },
				include: { members: true },
			});
			if (!project || project.removedAt)
				throw new HttpError(404, "Project not found");
			if (!count) throw new HttpError(409, STALE);
			await work(tx, project);
		});
		await this.workspaces.refreshProject(id);
	}

	private async view(project: Project, partial = false): Promise<View> {
		const { settings, defaultLocation } = await this.workspaces.getGlobal();
		const app: ProjectValues = {
			location: settings.location,
			setup: settings.setup,
			teardown: settings.teardown,
			copyIn: settings.copyIn,
			submodules: settings.submodules,
			branchPrefix: settings.branchPrefix,
			workIn: await this.appWorkIn(),
		};
		const places = new Map(
			await Promise.all(
				project.members.map(
					async (m) => [m.id, await placeOf(m.path)] as const,
				),
			),
		);
		const workIn = WorkInSchema.safeParse(project.workIn).data;
		const override = {
			...readProjectOverride(project.overrides),
			...(workIn ? { workIn } : {}),
		};
		const unreadable: ProjectSettingKey[] = [
			...unreadableInProject(project.overrides),
			...(project.workIn && !workIn ? (["workIn"] as const) : []),
		];
		const scripts = unreadableScripts(project.metadata);
		return {
			id: project.id,
			revision: project.settingsRevision,
			override,
			...(unreadable.length ? { unreadable } : {}),
			...(scripts.length ? { unreadableScripts: scripts } : {}),
			app,
			effective: resolveProjectValues(app, override),
			defaultLocation,
			missing: !!project.missingAt,
			partial,
			...((await readPreview(this.prisma, "choose-repositories")) === "on"
				? { grouped: isGrouped(project), lastRoots: lastRootIds(project) }
				: {}),
			members: [...project.members]
				.sort((a, b) => a.position - b.position)
				.map((m) => ({
					...unreadableOf(m),
					id: m.id,
					path: m.path,
					relative: below(project.url, m.path),
					added: m.added,
					ignored: m.ignored,
					missing: !!m.missingAt,
					destination: m.destination,
					override: readMemberOverride(m.overrides),
					place: places.get(m.id),
				})),
		};
	}

	private async appWorkIn() {
		const row = await this.prisma.setting.findUnique({
			where: { key: "threads.list" },
		});
		try {
			const stored = ThreadSettingsSchema.safeParse(
				JSON.parse(row?.value ?? "null"),
			);
			return stored.data?.newThreadsWorkIn ?? "worktree";
		} catch {
			return "worktree" as const;
		}
	}

	/** What git says of a folder; null when it has none. An empty repository counts. */
	private async check(path: string): Promise<FolderCheck | null> {
		try {
			return await this.repoSource.checkFolder(path);
		} catch (e) {
			if (e instanceof PlainFolderError) return null;
			if (e instanceof NoHeadError)
				return { root: e.root, prefix: e.prefix, branch: null, head: "" };
			throw new HttpError(400, (e as Error).message);
		}
	}

	private async repositoryAt(
		path: string,
	): Promise<{ path: string; gitDir: string }> {
		const real = await named(path);
		const check = await this.check(real);
		if (!check)
			throw new HttpError(
				400,
				`${real} has no git. Choose a repository's folder.`,
			);
		const root = await named(check.root);
		const folder = await gitFolder(root);
		if (folder.kind === "unknown")
			throw new HttpError(400, `Couldn't read ${root} just now. Try again.`);
		return {
			path: root,
			gitDir: "gitDir" in folder ? folder.gitDir : join(root, ".git"),
		};
	}
}

function unreadableOf(m: ProjectMember) {
	const unreadable = unreadableInMember(m.overrides);
	return unreadable.length ? { unreadable } : {};
}

function memberOf(project: Project, id: string): ProjectMember {
	const member = project.members.find((m) => m.id === id);
	if (!member) throw new HttpError(404, "Repository not found");
	return member;
}

const nextPosition = (members: readonly { position: number }[]) =>
	members.reduce((n, m) => Math.max(n, m.position + 1), 0);

const isFolder = (path: string) =>
	stat(path).then(
		(s) => s.isDirectory(),
		() => false,
	);

async function keptSubPath(
	root: string,
	subPath: string | null,
): Promise<string | null> {
	return subPath && (await isFolder(join(root, subPath))) ? subPath : null;
}

/** Locate only replaces a folder that is gone: live threads may work in one that is there. */
async function stillMissing(path: string): Promise<void> {
	if (await isFolder(path)) throw new HttpError(400, `${path} is still there.`);
}

/** The folder as the disk names it, so an alias is the same one. */
async function named(path: string): Promise<string> {
	let real: string | null;
	try {
		real = await canonical(path);
	} catch (e) {
		if (e instanceof CanonicalBusy) throw new HttpError(400, e.message);
		throw e;
	}
	if (!real) throw new HttpError(400, `No such folder: ${path}`);
	return real;
}

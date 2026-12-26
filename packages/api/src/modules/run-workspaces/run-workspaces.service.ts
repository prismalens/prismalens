// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	Inject,
	Injectable,
	Logger,
	type OnModuleDestroy,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import { windowsProgram } from "@prismalens/agent-host/path-lookup";
import { ensureAppDataDir, getAppDataDir } from "@prismalens/config";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type DiskWorkspace,
	type EditorId,
	type KeptWorkspace,
	type RunWorkspaceGlobal,
	type RunWorkspaceOverride,
	RunWorkspaceOverrideSchema,
	RunWorkspaceSchema,
	type RunWorkspaceSettings,
	RunWorkspaceSettingsSchema,
	resolveRunWorkspaceSettings,
	type ServiceKeptWorkspace,
	type WorkspaceRemoval,
	WorkspaceRemovalSchema,
} from "@prismalens/contracts";
import { z } from "zod";
import * as clock from "../../core/clock.js";
import {
	defaultMirrorRoot,
	setMirrorLocations,
	sweepOldMirrors,
	sweepUnusedMirrors,
} from "../../core/harness/mirror-location.js";
import { mirrorPathFor } from "../../core/harness/repo-source.service.js";
import {
	defaultWorktreeRoot,
	isRunBound,
	keptWorkspaces,
	type RecordedRemoval,
	readKept,
	removeKeptWorkspace,
	runIdOf,
	setRunWorkspaceSource,
	sweepRunWorktrees,
} from "../../core/harness/run-worktree.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { sameCheckout } from "../../infrastructure/dispatch/checkout-lease.js";
import {
	EVENT_BUS,
	type EventBus,
} from "../../infrastructure/dispatch/event-bus.js";
import { scriptRunBody } from "../../infrastructure/dispatch/script-runs.js";
import { recordBranches } from "../../infrastructure/dispatch/thread-worktrees.js";
import { momentScripts } from "../repositories/project-scripts.js";
import { readThreadContextSettings } from "../threads/thread-context-settings.js";
import { recordWatchEvent } from "../threads/watch-events.js";
import { cleanStorage, LOCATIONS_KEY } from "./clean-storage.js";
import { folderBytes, freeBytesAt } from "./disk-usage.js";
import {
	detectEditors,
	editorCommand,
	existingInsideRoot,
	launch,
} from "./editors.js";
import {
	readMemberOverride,
	readProjectOverride,
} from "./project-overrides.js";

const GLOBAL_KEY = "runWorkspace.global";
// Read only: a service's saved override still governs the workspaces it kept (#1673).
const SERVICE_OVERRIDE_PREFIX = "runWorkspace.service.";
const REMOVALS_KEY = "runWorkspace.removals";
const COPIES_KEY = "runWorkspace.copies";
const CopiesSchema = z.object({
	location: z.string().nullable(),
	previous: z.array(z.string()),
});
const REMOVALS_KEPT = 100;
const HOUR_MS = 60 * 60_000;
const PROJECT_OWN = {
	id: true,
	url: true,
	subPath: true,
	metadata: true,
	overrides: true,
	settingsRevision: true,
	members: { select: { id: true, path: true, overrides: true } },
} as const;
interface ProjectOwn {
	id: string;
	url: string;
	subPath: string | null;
	metadata: string | null;
	overrides: string | null;
	settingsRevision: number;
	members: { id: string; path: string; overrides: string | null }[];
}

export class RunWorkspaceNotFoundError extends Error {}

/**
 * Run workspace settings (#925): the global ones and each project's override, held in
 * memory for the run path and the sweeps, which read them synchronously. Sweeps at boot
 * (from dispatch, once these are loaded) and hourly.
 */
@Injectable()
export class RunWorkspacesService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(RunWorkspacesService.name);
	private global: RunWorkspaceSettings = DEFAULT_RUN_WORKSPACE_SETTINGS;
	private serviceOverrides = new Map<string, RunWorkspaceOverride>();
	private projects = new Map<
		string,
		{ revision: number; own: RunWorkspaceOverride }
	>();
	/** Every location a setting ever named, so a workspace left there is still swept and listed. */
	private locations = new Set<string>();
	private copies: z.infer<typeof CopiesSchema> = {
		location: null,
		previous: [],
	};
	private loaded: Promise<void> | null = null;
	private timer: NodeJS.Timeout | null = null;
	private sweeping: Promise<void> | null = null;
	private retaining: Promise<number> | null = null;
	private readonly quitting = new AbortController();
	private pending: RecordedRemoval[] = [];
	private writing: Promise<void> = Promise.resolve();
	private writeError: string | null = null;

	constructor(
		private readonly prisma: PrismaService,
		@Optional() @Inject(EVENT_BUS) private readonly bus?: EventBus,
	) {}

	onModuleInit(): Promise<void> {
		setRunWorkspaceSource({
			global: () => this.global,
			override: (id) => this.overrideOf(id),
			locations: () => [
				...this.locations,
				...[
					...this.serviceOverrides.values(),
					...[...this.projects.values()].map((p) => p.own),
				].flatMap((o) => (o.location ? [o.location] : [])),
			],
			record: (removals) => this.record(removals),
			rootSettings: async (runId) =>
				new Map(
					(
						await this.prisma.threadRoot.findMany({
							where: { threadId: runId },
							select: { destination: true, settings: true },
						})
					).map((r) => [
						r.destination,
						RunWorkspaceOverrideSchema.safeParse(parseJson(r.settings)).data ??
							{},
					]),
				),
			settled: () => this.settled(),
		});
		this.timer = clock.setInterval(() => void this.sweep(), HOUR_MS);
		this.timer.unref();
		return this.ready();
	}

	async onModuleDestroy(): Promise<void> {
		if (this.timer) clock.clearInterval(this.timer);
		this.quitting.abort();
		await this.retaining;
		await this.writing;
	}

	async clean(mode: "automatic" | "manual" | "inspect") {
		await this.ready();
		return cleanStorage(
			mode === "inspect" ? getAppDataDir() : ensureAppDataDir(),
			mode,
			async (id) => {
				if (isRunBound(id)) return { status: "running", endReason: null };
				return this.prisma.investigation.findUnique({
					where: { id },
					select: { status: true, endReason: true },
				});
			},
			[...this.locations],
		);
	}

	retainFiles(): Promise<number> {
		this.retaining ??= this.clean("automatic")
			.then(async (result) => {
				await sweepUnusedMirrors(async () => {
					const repositories = await this.prisma.repository.findMany({
						where: { sourceKind: "url" },
						select: { url: true },
					});
					return new Set(
						repositories.map(({ url }) =>
							mirrorPathFor(url, defaultMirrorRoot()),
						),
					);
				}, this.quitting.signal);
				return result.bytes;
			})
			.catch((error) => {
				this.logger.warn(`Could not prune home files: ${error}`);
				return 0;
			})
			.finally(() => {
				this.retaining = null;
			});
		return this.retaining;
	}

	/** Settings loaded; dispatch awaits it before its boot sweep. */
	ready(): Promise<void> {
		this.loaded ??= this.load().catch((e) => {
			this.loaded = null;
			this.logger.warn(
				`Could not load the run workspace settings; the defaults apply: ${(e as Error).message}`,
			);
		});
		return this.loaded;
	}

	private async load(): Promise<void> {
		const rows = await this.prisma.setting.findMany({
			where: { key: { startsWith: "runWorkspace." } },
		});
		for (const row of rows) {
			const value = parseJson(row.value);
			if (row.key === COPIES_KEY) {
				const parsed = CopiesSchema.safeParse(value);
				if (parsed.success) this.copies = parsed.data;
			} else if (row.key === LOCATIONS_KEY) {
				const parsed = z.array(z.string()).safeParse(value);
				if (parsed.success) for (const l of parsed.data) this.locations.add(l);
			} else if (row.key === GLOBAL_KEY) {
				const parsed = RunWorkspaceSettingsSchema.safeParse({
					...DEFAULT_RUN_WORKSPACE_SETTINGS,
					...(value as object),
				});
				if (parsed.success) this.global = parsed.data;
			} else if (row.key.startsWith(SERVICE_OVERRIDE_PREFIX)) {
				const parsed = RunWorkspaceOverrideSchema.safeParse(value);
				if (parsed.success)
					this.serviceOverrides.set(
						row.key.slice(SERVICE_OVERRIDE_PREFIX.length),
						parsed.data,
					);
			}
		}
		// A removed project's kept worktrees are still swept by its own rules.
		const projects = await this.prisma.withRemoved.repository.findMany({
			where: {
				OR: [
					{ overrides: { not: null } },
					{ metadata: { contains: '"moments"' } },
					{ members: { some: { overrides: { not: null } } } },
				],
			},
			select: PROJECT_OWN,
		});
		for (const row of projects) this.holdProject(row);
		setMirrorLocations(this.copies.location, this.copies.previous);
	}

	private overrideOf(ownerId: string): RunWorkspaceOverride | undefined {
		return (
			this.projects.get(ownerId)?.own ?? this.serviceOverrides.get(ownerId)
		);
	}

	/** Reads a project's values again after a change to them, for the next checkout and every sweep. */
	async refreshProject(id: string): Promise<void> {
		await this.ready();
		const row = await this.prisma.withRemoved.repository.findUnique({
			where: { id },
			select: PROJECT_OWN,
		});
		if (!row) return;
		this.holdProject(row);
	}

	/** Stores a location before an edit that names it commits, so a sweep always looks there. */
	rememberLocations(...named: (string | null | undefined)[]): Promise<void> {
		return this.remember(...named);
	}

	/** The project's values with its own repository's exceptions on top; an older read never lands on a newer one. */
	private holdProject(row: ProjectOwn): void {
		const held = this.projects.get(row.id);
		if (held && held.revision > row.settingsRevision) return;
		const { workIn: _, ...project } = readProjectOverride(row.overrides);
		const self = row.members.find((m) => m.path === row.url);
		this.projects.set(row.id, {
			revision: row.settingsRevision,
			own: {
				...project,
				...readMemberOverride(self?.overrides ?? null),
				scripts: momentScripts(row, self),
			},
		});
	}

	private async liveIds(): Promise<Set<string>> {
		const live = await this.prisma.investigation.findMany({
			where: {
				OR: [
					{ status: { in: ["pending", "running"] } },
					{ commands: { some: { state: "running" } } },
				],
			},
			select: { id: true },
		});
		return new Set(live.map((r) => r.id));
	}

	/** The hourly sweep; a live run's workspace is never touched, and two sweeps never overlap. */
	sweep(): Promise<void> {
		this.sweeping ??= (async () => {
			try {
				await this.retainFiles();
				await this.ready();
				const liveIds = await this.liveIds();
				const interrupted = await interruptedRunIds(this.prisma);
				await sweepRunWorktrees({
					hasRun: async (id) =>
						!!(await this.prisma.investigation.findUnique({
							where: { id },
							select: { id: true },
						})),
					isLive: (id) => liveIds.has(id),
					isInterrupted: (id) => interrupted.has(id),
				});
				await this.sweepCopies();
			} catch (e) {
				this.logger.warn(
					`Could not sweep run workspaces: ${(e as Error).message}`,
				);
			} finally {
				this.sweeping = null;
			}
		})();
		return this.sweeping;
	}

	async getGlobal(): Promise<Omit<RunWorkspaceGlobal, "canEdit">> {
		await this.ready();
		return {
			settings: this.global,
			defaultLocation: defaultWorktreeRoot(),
			copies: { ...this.copies, defaultLocation: defaultMirrorRoot() },
		};
	}

	/** New copies go to `location`; the folder before it is remembered until its copies are unused. */
	async setCopies(location: string | null) {
		await this.ready();
		const before = this.copies.location;
		const previous =
			before === location
				? this.copies.previous
				: [
						...new Set([
							...this.copies.previous,
							before ?? defaultMirrorRoot(),
						]),
					];
		await this.saveCopies({ location, previous });
		return this.getGlobal();
	}

	private async saveCopies(next: z.infer<typeof CopiesSchema>): Promise<void> {
		const value = JSON.stringify(next);
		await this.prisma.setting.upsert({
			where: { key: COPIES_KEY },
			create: { key: COPIES_KEY, value, type: "json", category: "runs" },
			update: { value },
		});
		this.copies = next;
		setMirrorLocations(next.location, next.previous);
	}

	/** Old copy folders are dropped once no workspace uses a copy in them. */
	private async sweepCopies(): Promise<void> {
		if (!this.copies.previous.length) return;
		const still = await sweepOldMirrors(this.quitting.signal);
		if (still.length !== this.copies.previous.length)
			await this.saveCopies({ ...this.copies, previous: still });
	}

	async setGlobal(settings: RunWorkspaceSettings) {
		// Remembered first: a location the settings stop naming is still swept (#925 review).
		await this.remember(this.global.location, settings.location);
		await this.prisma.setting.upsert({
			where: { key: GLOBAL_KEY },
			create: {
				key: GLOBAL_KEY,
				value: JSON.stringify(settings),
				type: "json",
				category: "runs",
			},
			update: { value: JSON.stringify(settings) },
		});
		this.global = settings;
		return this.getGlobal();
	}

	private async remember(
		...named: (string | null | undefined)[]
	): Promise<void> {
		const next = new Set(this.locations);
		for (const l of named) if (l) next.add(l);
		if (next.size === this.locations.size) return;
		const value = JSON.stringify([...next]);
		await this.prisma.setting.upsert({
			where: { key: LOCATIONS_KEY },
			create: { key: LOCATIONS_KEY, value, type: "json", category: "runs" },
			update: { value },
		});
		// Only once stored: a failed write is retried by the next save.
		this.locations = next;
	}

	async removals(): Promise<WorkspaceRemoval[]> {
		await this.writing;
		const row = await this.prisma.setting.findUnique({
			where: { key: REMOVALS_KEY },
		});
		const parsed = z
			.array(WorkspaceRemovalSchema)
			.safeParse(parseJson(row?.value ?? "[]"));
		return parsed.success ? parsed.data : [];
	}

	/** Every removal stored; one whose write failed is tried again, and fails this if it must wait. */
	private async settled(): Promise<void> {
		await this.writing;
		if (!this.pending.length) return;
		this.record([]);
		await this.writing;
		if (this.pending.length)
			throw new Error(
				`Could not record workspace removals: ${this.writeError ?? "try again"}`,
			);
	}

	/** Newest first, the last {@link REMOVALS_KEPT}; writes are queued so none is lost. */
	private record(removals: RecordedRemoval[]): void {
		this.pending.push(...removals);
		this.writing = this.writing
			.then(async () => {
				const batch = [...this.pending];
				if (!batch.length) return;
				// A folder PrismaLens removed itself is made again in silence, never reported as gone.
				for (const r of batch) {
					if (!r.removed || !r.runId || r.reason === "gone") continue;
					if (r.branch !== undefined)
						await recordBranches(this.prisma, r.runId, [
							{ dir: r.dir, branch: r.branch },
						]);
					const row = await this.prisma.investigation.findUnique({
						where: { id: r.runId },
						select: { keptWorktrees: true },
					});
					if (!row?.keptWorktrees) continue;
					const left = readKept(row.keptWorktrees).filter(
						(dir) => !sameCheckout(dir, r.dir),
					);
					await this.prisma.investigation.updateMany({
						where: { id: r.runId },
						data: { keptWorktrees: JSON.stringify(left) },
					});
				}
				const row = await this.prisma.setting.findUnique({
					where: { key: REMOVALS_KEY },
				});
				const before = z
					.array(WorkspaceRemovalSchema)
					.safeParse(parseJson(row?.value ?? "[]"));
				const value = JSON.stringify(
					[
						...batch.toReversed().map(({ ran: _ran, ...r }) => r),
						...(before.success ? before.data : []),
					].slice(0, REMOVALS_KEPT),
				);
				await this.prisma.setting.upsert({
					where: { key: REMOVALS_KEY },
					create: { key: REMOVALS_KEY, value, type: "json", category: "runs" },
					update: { value },
				});
				this.pending.splice(0, batch.length);
				for (const r of batch) await this.tellThread(r);
			})
			.catch((e) => {
				this.writeError = (e as Error).message;
				this.logger.warn(
					`Could not record workspace removals: ${this.writeError}`,
				);
			});
	}

	/** What ran before a worktree was removed, in its thread, dated at the thread's last event so it doesn't read as activity. */
	private async tellThread(r: RecordedRemoval): Promise<void> {
		if (!r.runId || !r.ran?.length || !this.bus) return;
		try {
			const last = await this.prisma.investigationEvent.findFirst({
				where: { investigationId: r.runId },
				orderBy: { seq: "desc" },
				select: { createdAt: true },
			});
			if (!last) return;
			const batch = randomUUID();
			for (const [i, result] of r.ran.entries())
				await recordWatchEvent(
					this.prisma,
					this.bus,
					r.runId,
					await scriptRunBody(r.runId, "worktree-removed", batch, i, result),
					last.createdAt,
				);
		} catch (e) {
			this.logger.warn(
				`Could not record what ran before ${r.dir} was removed: ${(e as Error).message}`,
			);
		}
	}

	/** A finished run's workspaces still on disk, kept by its rule or by a guard, with the latest reason recorded. */
	async listForRun(runId: string): Promise<KeptWorkspace[]> {
		const run = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { status: true },
		});
		if (run?.status === "pending" || run?.status === "running") return [];
		const history = await this.removals();
		const plain = await this.plainRuns([runId]);
		return keptWorkspaces(runId, true).map((w) =>
			this.toKept(w, history, plain.has(runId)),
		);
	}

	/** The removal history as Settings shows it, worded by what started each run. */
	async removalHistory(): Promise<WorkspaceRemoval[]> {
		const history = await this.removals();
		const plain = await this.plainRuns(
			history.flatMap((r) => (r.runId ? [r.runId] : [])),
		);
		return history.map((r) =>
			r.runId && plain.has(r.runId)
				? { ...r, reason: byTrigger(r.reason, true) }
				: r,
		);
	}

	/** The runs still stored: their "until resolved" means until removed. */
	private async plainRuns(ids: string[]): Promise<Set<string>> {
		if (!ids.length) return new Set();
		const runs = await this.prisma.investigation.findMany({
			where: { id: { in: [...new Set(ids)] } },
			select: { id: true },
		});
		return new Set(runs.map((r) => r.id));
	}

	/**
	 * Every run's workspace with its size, largest first, and the free space beside them:
	 * what Free space lists when a full disk blocked a thread (#1101 git.worktree-disk).
	 */
	async disk(): Promise<{
		workspaces: DiskWorkspace[];
		freeBytes: number | null;
	}> {
		const history = await this.removals();
		const found = keptWorkspaces(undefined, true).flatMap((w) => {
			const runId = runIdOf(w.dir);
			return runId ? [{ w, runId }] : [];
		});
		const runs = await this.prisma.investigation.findMany({
			where: { id: { in: [...new Set(found.map((f) => f.runId))] } },
			select: {
				id: true,
				title: true,
			},
		});
		const titles = new Map(runs.map((r) => [r.id, r.title]));
		const plain = new Set(runs.map((r) => r.id));
		const live = await this.liveIds();
		const workspaces = await Promise.all(
			found.map(async ({ w, runId }) => ({
				...this.toKept(w, history, plain.has(runId)),
				runId,
				title: titles.get(runId) ?? null,
				bytes: await folderBytes(w.dir),
				live: isRunBound(runId) || live.has(runId),
			})),
		);
		workspaces.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
		return { workspaces, freeBytes: await freeBytesAt(defaultWorktreeRoot()) };
	}

	/** Every project's kept workspaces, for Settings' warning about a project holding too many. */
	async listKept(): Promise<ServiceKeptWorkspace[]> {
		const history = await this.removals();
		const kept = keptWorkspaces().flatMap((w) => {
			const runId = runIdOf(w.dir);
			return runId && w.project ? [{ w, runId, serviceId: w.project }] : [];
		});
		const plain = await this.plainRuns(kept.map((k) => k.runId));
		const projects = await this.prisma.repository.findMany({
			where: { id: { in: [...new Set(kept.map((k) => k.serviceId))] } },
			select: { id: true, fullName: true },
		});
		const names = new Map(projects.map((p) => [p.id, p.fullName] as const));
		return kept.map(({ w, runId, serviceId }) => ({
			...this.toKept(w, history, plain.has(runId)),
			runId,
			serviceId,
			serviceName: names.get(serviceId) ?? null,
		}));
	}

	private toKept(
		w: ReturnType<typeof keptWorkspaces>[number],
		history: WorkspaceRemoval[],
		plain = false,
	): KeptWorkspace {
		const reason =
			history.find((r) => r.dir === w.dir && !r.removed)?.reason ??
			(w.loose
				? "changed"
				: keptReason(
						resolveRunWorkspaceSettings(
							this.global,
							w.project ? this.overrideOf(w.project) : undefined,
						).effective,
					));
		return {
			dir: w.dir,
			serviceId: w.project ?? null,
			method: w.method,
			keptAt: w.keptAt ?? w.createdAt,
			// No thread has an incident to resolve, so it stays until removed (#1101).
			reason:
				plain && reason === "keep-until-resolved"
					? "keep-until-removed"
					: reason,
		};
	}

	/** Only a directory the listing names for this run; never a path the caller made up. */
	private kept(runId: string, dir: string): string {
		const found = keptWorkspaces(runId, true).find((w) => w.dir === dir);
		if (!found) throw new RunWorkspaceNotFoundError("No kept workspace there");
		return found.dir;
	}

	remove(runId: string, dir: string) {
		const found = this.kept(runId, dir);
		return this.liveIds().then((live) =>
			live.has(runId)
				? { removed: false, reason: "live" }
				: removeKeptWorkspace(found),
		);
	}

	/**
	 * The run's own workspace, or a file in it, in an editor (#1024). The path must stay
	 * inside the recorded cwd; the editor gets an argument array, never a shell.
	 */
	async openInEditor(input: {
		id: string;
		path?: string;
		line?: number;
		editor?: EditorId | "system";
	}): Promise<{ opened: boolean; editor: EditorId | "system" }> {
		const run = await this.prisma.investigation.findUnique({
			where: { id: input.id },
			select: { workspace: true },
		});
		const ws = run
			? RunWorkspaceSchema.safeParse(parseJson(run.workspace ?? "")).data
			: undefined;
		if (!ws)
			throw new RunWorkspaceNotFoundError("The run recorded no workspace");
		const target = await existingInsideRoot(ws.cwd, input.path);
		if (!target)
			throw new RunWorkspaceNotFoundError("No such file in the workspace");
		return this.openAt(target, input);
	}

	/** Opens a path in an editor, the file manager, or the saved default; the caller vouches for it. */
	async openAt(
		target: string,
		input: { line?: number; editor?: EditorId | "system" },
	): Promise<{ opened: boolean; editor: EditorId | "system" }> {
		const editor =
			input.editor ?? (await readThreadContextSettings(this.prisma)).editor;
		const found = detectEditors().find((e) => e.id === editor);
		if (editor !== "system" && !found)
			throw new RunWorkspaceNotFoundError(`${editor} is not installed`);
		const [cmd, args] = editorCommand(editor, target, input.line, {
			platform: process.platform,
			...(found ? { command: found.command } : {}),
		});
		const opened = await launch(cmd, args);
		if (!opened) this.logger.warn(`Could not start ${cmd} for ${target}`);
		return { opened, editor };
	}

	open(runId: string, dir: string): { opened: boolean } {
		return this.reveal(this.kept(runId, dir));
	}

	/** Opens a folder in this computer's file manager; the caller vouches for the path. */
	reveal(target: string): { opened: boolean } {
		const [cmd, args] =
			process.platform === "win32"
				? [windowsProgram("explorer.exe"), [target]]
				: process.platform === "darwin"
					? ["open", [target]]
					: ["xdg-open", [target]];
		try {
			const child = spawn(cmd, args, {
				windowsHide: true,
				detached: true,
				stdio: "ignore",
			});
			child.on("error", (e) =>
				this.logger.warn(`Could not open ${target}: ${e.message}`),
			);
			child.unref();
			return { opened: true };
		} catch {
			return { opened: false };
		}
	}
}

/**
 * Runs a restart cut off (main's `endReason: "interrupted"`) that no follow-up has resumed
 * since, as `DispatchService.afterRestart` reads it. Neither sweep removes their workspaces (#981).
 */
export async function interruptedRunIds(
	prisma: Pick<PrismaService, "investigation">,
): Promise<Set<string>> {
	const rows = await prisma.investigation.findMany({
		where: {
			endReason: "interrupted",
			events: { none: { event: { contains: '"resumed":[' } } },
		},
		select: { id: true },
	});
	return new Set(rows.map((r) => r.id));
}

function byTrigger(reason: string, plain: boolean): string {
	return plain && reason === "keep-until-resolved"
		? "keep-until-removed"
		: reason;
}

function keptReason(s: RunWorkspaceSettings): string {
	return s.retention.kind === "keep-days" ||
		s.retention.kind === "keep-until-resolved"
		? s.retention.kind
		: "changed";
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

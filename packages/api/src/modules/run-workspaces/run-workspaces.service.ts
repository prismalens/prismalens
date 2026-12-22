// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import {
	Injectable,
	Logger,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { ensureAppDataDir, getAppDataDir } from "@prismalens/config";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type DiskWorkspace,
	type EditorId,
	type KeptWorkspace,
	type MemberOverride,
	MemberOverrideSchema,
	type ProjectOverride,
	ProjectOverrideSchema,
	type RunWorkspaceGlobal,
	type RunWorkspaceOverride,
	RunWorkspaceOverrideSchema,
	RunWorkspaceSchema,
	type RunWorkspaceSettings,
	RunWorkspaceSettingsSchema,
	resolveRunWorkspaceSettings,
	type ServiceKeptWorkspace,
	type ServiceWorkspace,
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
	readKept,
	removeKeptWorkspace,
	runIdOf,
	setRunWorkspaceSource,
	sweepRunWorktrees,
} from "../../core/harness/run-worktree.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { sameCheckout } from "../../infrastructure/dispatch/checkout-lease.js";
import { alertStarted } from "../attention/alert-started.js";
import { readThreadContextSettings } from "../threads/thread-context-settings.js";
import { cleanStorage, LOCATIONS_KEY } from "./clean-storage.js";
import { folderBytes, freeBytesAt } from "./disk-usage.js";
import {
	detectEditors,
	editorCommand,
	existingInsideRoot,
	launch,
} from "./editors.js";

const GLOBAL_KEY = "runWorkspace.global";
const OVERRIDE_PREFIX = "runWorkspace.service.";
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
	overrides: true,
	settingsRevision: true,
	members: { select: { path: true, overrides: true } },
} as const;
interface ProjectOwn {
	id: string;
	url: string;
	overrides: string | null;
	settingsRevision: number;
	members: { path: string; overrides: string | null }[];
}

export class RunWorkspaceNotFoundError extends Error {}

/**
 * Run workspace settings (#925): the global ones and each project's and service's override, held in
 * memory for the run path and the sweeps, which read them synchronously. Sweeps at boot
 * (from dispatch, once these are loaded) and hourly.
 */
@Injectable()
export class RunWorkspacesService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(RunWorkspacesService.name);
	private global: RunWorkspaceSettings = DEFAULT_RUN_WORKSPACE_SETTINGS;
	private overrides = new Map<string, RunWorkspaceOverride>();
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
	private pending: WorkspaceRemoval[] = [];
	private writing: Promise<void> = Promise.resolve();
	private writeError: string | null = null;

	constructor(private readonly prisma: PrismaService) {}

	onModuleInit(): Promise<void> {
		setRunWorkspaceSource({
			global: () => this.global,
			override: (id) => this.overrideOf(id),
			locations: () => [
				...this.locations,
				...[
					...this.overrides.values(),
					...[...this.projects.values()].map((p) => p.own),
				].flatMap((o) => (o.location ? [o.location] : [])),
			],
			serviceIdOf: async (name) =>
				(
					await this.prisma.service.findUnique({
						where: { name },
						select: { id: true },
					})
				)?.id ?? null,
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
				});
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
			} else if (row.key.startsWith(OVERRIDE_PREFIX)) {
				const parsed = RunWorkspaceOverrideSchema.safeParse(value);
				if (parsed.success)
					this.overrides.set(
						row.key.slice(OVERRIDE_PREFIX.length),
						parsed.data,
					);
			}
		}
		// A removed project's kept worktrees are still swept by its own rules.
		const projects = await this.prisma.withRemoved.repository.findMany({
			where: {
				OR: [
					{ overrides: { not: null } },
					{ members: { some: { overrides: { not: null } } } },
				],
			},
			select: PROJECT_OWN,
		});
		for (const row of projects) this.holdProject(row);
		setMirrorLocations(this.copies.location, this.copies.previous);
	}

	private overrideOf(ownerId: string): RunWorkspaceOverride | undefined {
		return this.projects.get(ownerId)?.own ?? this.overrides.get(ownerId);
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
			own: { ...project, ...readMemberOverride(self?.overrides ?? null) },
		});
	}

	/** The hourly sweep; a live run's workspace is never touched, and two sweeps never overlap. */
	sweep(): Promise<void> {
		this.sweeping ??= (async () => {
			try {
				await this.retainFiles();
				await this.ready();
				const [live, resolved] = await Promise.all([
					this.prisma.investigation.findMany({
						where: { status: { in: ["pending", "running"] } },
						select: { id: true },
					}),
					this.prisma.investigation.findMany({
						where: { incident: { status: { in: ["resolved", "closed"] } } },
						select: { id: true },
					}),
				]);
				const liveIds = new Set(live.map((r) => r.id));
				const resolvedIds = new Set(resolved.map((r) => r.id));
				const interrupted = await interruptedRunIds(this.prisma);
				await sweepRunWorktrees({
					hasRun: async (id) =>
						!!(await this.prisma.investigation.findUnique({
							where: { id },
							select: { id: true },
						})),
					isLive: (id) => liveIds.has(id),
					isResolved: (id) => resolvedIds.has(id),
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
		const still = await sweepOldMirrors();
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

	async getService(
		serviceId: string,
	): Promise<Omit<ServiceWorkspace, "canEdit">> {
		await this.ready();
		await this.requireService(serviceId);
		const override = this.overrides.get(serviceId) ?? {};
		const { effective, inherited } = resolveRunWorkspaceSettings(
			this.global,
			override,
		);
		return { serviceId, override, effective, inherited };
	}

	async setService(serviceId: string, override: RunWorkspaceOverride) {
		await this.requireService(serviceId);
		const own = Object.fromEntries(
			Object.entries(override).filter(([, v]) => v !== undefined),
		) as RunWorkspaceOverride;
		const key = `${OVERRIDE_PREFIX}${serviceId}`;
		if (Object.keys(own).length === 0) {
			await this.remember(this.overrides.get(serviceId)?.location);
			await this.prisma.setting.deleteMany({ where: { key } });
			this.overrides.delete(serviceId);
		} else {
			await this.remember(
				this.overrides.get(serviceId)?.location,
				own.location,
			);
			await this.prisma.setting.upsert({
				where: { key },
				create: {
					key,
					value: JSON.stringify(own),
					type: "json",
					category: "runs",
				},
				update: { value: JSON.stringify(own) },
			});
			this.overrides.set(serviceId, own);
		}
		return this.getService(serviceId);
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

	private async requireService(id: string): Promise<void> {
		const found = await this.prisma.service.findUnique({
			where: { id },
			select: { id: true },
		});
		if (!found) throw new RunWorkspaceNotFoundError("Service not found");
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
	private record(removals: WorkspaceRemoval[]): void {
		this.pending.push(...removals);
		this.writing = this.writing
			.then(async () => {
				const batch = [...this.pending];
				if (!batch.length) return;
				// A folder PrismaLens removed itself is made again in silence, never reported as gone.
				for (const r of batch) {
					if (!r.removed || !r.runId || r.reason === "gone") continue;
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
					[...batch.toReversed(), ...(before.success ? before.data : [])].slice(
						0,
						REMOVALS_KEPT,
					),
				);
				await this.prisma.setting.upsert({
					where: { key: REMOVALS_KEY },
					create: { key: REMOVALS_KEY, value, type: "json", category: "runs" },
					update: { value },
				});
				this.pending.splice(0, batch.length);
			})
			.catch((e) => {
				this.writeError = (e as Error).message;
				this.logger.warn(
					`Could not record workspace removals: ${this.writeError}`,
				);
			});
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

	/** The runs a person started, not an alert: their "until resolved" means until removed. */
	private async plainRuns(ids: string[]): Promise<Set<string>> {
		if (!ids.length) return new Set();
		const runs = await this.prisma.investigation.findMany({
			where: { id: { in: [...new Set(ids)] } },
			select: {
				id: true,
				triggerType: true,
				scheduleId: true,
				incidentId: true,
			},
		});
		return new Set(runs.filter((r) => !alertStarted(r)).map((r) => r.id));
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
				triggerType: true,
				scheduleId: true,
				incidentId: true,
			},
		});
		const titles = new Map(runs.map((r) => [r.id, r.title]));
		const plain = new Set(
			runs.filter((r) => !alertStarted(r)).map((r) => r.id),
		);
		const workspaces = await Promise.all(
			found.map(async ({ w, runId }) => ({
				...this.toKept(w, history, plain.has(runId)),
				runId,
				title: titles.get(runId) ?? null,
				bytes: await folderBytes(w.dir),
				live: isRunBound(runId),
			})),
		);
		workspaces.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
		return { workspaces, freeBytes: await freeBytesAt(defaultWorktreeRoot()) };
	}

	/** Every service's kept workspaces, for Settings' warning about a service holding too many. */
	async listKept(): Promise<ServiceKeptWorkspace[]> {
		const history = await this.removals();
		const kept = keptWorkspaces().flatMap((w) => {
			const runId = runIdOf(w.dir);
			return runId && w.project ? [{ w, runId, serviceId: w.project }] : [];
		});
		const services = await this.prisma.service.findMany({
			where: { id: { in: [...new Set(kept.map((k) => k.serviceId))] } },
			select: { id: true, name: true },
		});
		const plain = await this.plainRuns(kept.map((k) => k.runId));
		const projects = await this.prisma.repository.findMany({
			where: { id: { in: [...new Set(kept.map((k) => k.serviceId))] } },
			select: { id: true, fullName: true },
		});
		const names = new Map([
			...services.map((s) => [s.id, s.name] as const),
			...projects.map((p) => [p.id, p.fullName] as const),
		]);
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
			keptReason(
				resolveRunWorkspaceSettings(
					this.global,
					w.project ? this.overrideOf(w.project) : undefined,
				).effective,
			);
		return {
			dir: w.dir,
			serviceId: w.project ?? null,
			method: w.method,
			keptAt: w.keptAt ?? w.createdAt,
			// A person's thread has no alert to resolve, so it stays until removed (#1101).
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
		return removeKeptWorkspace(this.kept(runId, dir));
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
				? ["explorer.exe", [target]]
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

export function readProjectOverride(json: string | null): ProjectOverride {
	return ProjectOverrideSchema.safeParse(parseJson(json ?? "")).data ?? {};
}

export function readMemberOverride(json: string | null): MemberOverride {
	return MemberOverrideSchema.safeParse(parseJson(json ?? "")).data ?? {};
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

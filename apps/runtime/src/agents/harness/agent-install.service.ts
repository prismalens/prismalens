// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { probeAgent, probeVersion, shimTarget } from "@prismalens/agent-host";
import {
	factMismatches,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { z } from "zod";
import * as clock from "../../host/clock.js";
import {
	type AgentSource,
	type LaunchCopies,
	resolveOnPath,
	shippedAdapter,
	shippedVersion,
} from "../../host/config/harness-selection.js";
import { rename, rm } from "../../host/config/held-files.js";
import {
	bundledAgentCompat,
	type ComponentId,
	homePaths,
	isNewer,
	managedComponents,
} from "../../host/config/index.js";
import { once } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import { isolateCheck } from "../engine/index.js";
import {
	AgentInstallError,
	type Artifact,
	digest,
	stageArtifact,
} from "./agent-artifact.js";
import type { AgentChannels } from "./agent-channels.js";

export { AgentInstallError };

export interface StagedAgent {
	archiveUrl?: string;
	versionArgs?: string[];
	args?: string[];
	tmp?: string;
	component: ComponentId;
	version: string;
	entry: string;
	/** A managed adapter's agent program, as a launch pairs them. */
	companion?: string;
	/** The managed adapter script an agent program will run with; the shipped one when absent. */
	adapter?: string;
	pathDirs: string[];
	env: Record<string, string>;
	signal?: AbortSignal;
}

function expectedVersion({ component, version, archiveUrl }: StagedAgent) {
	if (!archiveUrl || managedComponents[component]?.versionFormat !== "calendar")
		return version;
	// The registry gives the date, but Cursor prints the exact build in its download path.
	const build =
		/^https:\/\/downloads\.cursor\.com\/lab\/((\d+\.\d+\.\d+)-[a-f0-9]+)\//.exec(
			archiveUrl,
		);
	return build?.[2] === version ? build[1] : version;
}

export async function qualifyAgent(
	staged: StagedAgent,
	reportFacts?: (mismatches: string[]) => void,
) {
	const { component, entry, version, signal } = staged;
	const row = Object.values(HARNESS_REGISTRY).find(
		(item) =>
			item.managed?.cli === component || item.managed?.adapter === component,
	);
	if (!row?.managed) throw new AgentInstallError("unavailable");
	const adapter = row.managed.adapter === component;
	const script = adapter
		? entry
		: row.adapterPackage &&
			(staged.adapter ?? shippedAdapter(row.adapterPackage));
	if (row.adapterPackage && !script) throw new AgentInstallError("unavailable");
	// codex-acp 2.16 starts codex at launch and, without CODEX_PATH, looks for an @openai/codex we never ship.
	if (adapter && row.companionBinary && !staged.companion)
		throw new AgentInstallError(
			"unavailable",
			`no ${row.companionBinary} to run`,
		);
	const home = await mkdtemp(join(staged.tmp ?? tmpdir(), "profile-"));
	try {
		const run = {
			configDir: home,
			dataDir: home,
			cwd: home,
			shipped: !!script,
			companionPath: adapter
				? staged.companion && shimTarget(staged.companion)
				: entry,
		};
		const env: Record<string, string> = {
			HOME: home,
			USERPROFILE: home,
			APPDATA: home,
			LOCALAPPDATA: home,
			XDG_CONFIG_HOME: home,
			XDG_CACHE_HOME: home,
			XDG_DATA_HOME: home,
			XDG_STATE_HOME: home,
			TMP: home,
			TEMP: home,
			TMPDIR: home,
			ELECTRON_RUN_AS_NODE: "1",
			PATH: [...staged.pathDirs, dirname(entry), process.env.PATH ?? ""].join(
				delimiter,
			),
			...row.acpEnv(run),
			...staged.env,
		};
		for (const key of ["SystemRoot", "ComSpec", "PATHEXT", "WINDIR", "LANG"]) {
			const value = process.env[key];
			if (value) env[key] = value;
		}
		signal?.throwIfAborted();
		if (adapter) {
			const bundled = JSON.parse(
				await readFile(join(dirname(entry), "bundled.json"), "utf8"),
			)?.[row.adapterPackage ?? ""];
			if (bundled?.version !== version || bundled.script !== basename(entry))
				throw new AgentInstallError("version");
		} else {
			// A cold Windows shim took 42 s on the hosted runner. Only installation waits this long.
			const timeout = process.platform === "win32" ? 60_000 : 5_000;
			const check = await probeVersion(
				entry,
				timeout,
				env,
				home,
				signal,
				staged.versionArgs,
			);
			if ("failure" in check) throw new AgentInstallError("version", check);
			const expected = expectedVersion(staged);
			if (check.version !== expected)
				throw new AgentInstallError("version", {
					failure: "mismatch",
					expected,
					actual: check.version,
				});
		}
		const prepared = await isolateCheck(
			row.managed.cli,
			{ env, args: staged.args ?? row.acpArgs(run) },
			{
				runDir: home,
				mcp: [],
				versionOf: async () => (adapter ? null : version),
			},
		);
		signal?.throwIfAborted();
		const result = await probeAgent({
			agent: row.managed.cli,
			command: script ? process.execPath : entry,
			args: script ? [script, ...prepared.args] : prepared.args,
			env: prepared.env,
			cwd: home,
			initializeOnly: true,
			signal,
		});
		if (!result.raw.initialize)
			throw new AgentInstallError("qualification", result.detail);
		reportFacts?.(factMismatches(row.facts, result.raw.initialize));
	} finally {
		await discard(home).catch(() => undefined);
	}
}

interface InstallOptions {
	home: string;
	channels?: AgentChannels;
	resolve?: (component: ComponentId, version: string) => Promise<Artifact>;
	qualify: (staged: StagedAgent) => Promise<void>;
	/** An agent's launch settings: its Binary path and the source (managed or own) it runs from. */
	launchSettings?: (
		id: HarnessId,
	) => Promise<{ binaryPath?: string; source?: AgentSource }>;
	/** The versions of what the person runs in place of PrismaLens's copies; null when unread. */
	ownVersions?: (
		id: HarnessId,
	) => Promise<{ cli?: string | null; adapter?: string | null }>;
}

const versionName = z.string().regex(/^\d(?:[\w.+-]*[\w+-])?$/);
const localPath = z
	.string()
	.refine((value) =>
		value
			.split(/[\\/]/)
			.every(
				(part) => part && part !== "." && part !== ".." && !part.includes(":"),
			),
	);
const marker = z.object({
	entry: localPath,
	args: z.array(z.string()).default([]),
	entrySha256: z.string().regex(/^[a-f0-9]{64}$/),
	payloadSha256: z.string().optional(),
	pathDirs: z.array(localPath),
});
interface Progress {
	phase: "idle" | "downloading" | "checking" | "failed";
	error?: AgentInstallError["code"];
}
const components = Object.keys(managedComponents) as ComponentId[];
const stateSchema = z.object({
	active: versionName,
	previous: versionName.nullable(),
});
type State = z.infer<typeof stateSchema>;
/** The selections a change to both halves replaces, kept until the change is whole. */
const journalSchema = z.array(
	z.object({
		component: z.enum(components),
		state: stateSchema.nullable(),
	}),
);
type Journal = z.infer<typeof journalSchema>;
const discard = (path: string) =>
	rm(path, { recursive: true, force: true, maxRetries: 5 });
function absent(error: unknown) {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

// Missing state retires every version. Damaged state keeps them available for repair.
async function readState(dir: string): Promise<State | null | undefined> {
	try {
		return stateSchema.safeParse(
			JSON.parse(await readFile(join(dir, "state.json"), "utf8")),
		).data;
	} catch (error) {
		if (absent(error)) return null;
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}

async function executable(path: string) {
	const info = await lstat(path);
	return (
		info.isFile() && (process.platform === "win32" || (info.mode & 0o100) !== 0)
	);
}

async function installedDirectory(root: string, parts: string[]) {
	let dir = root;
	if (!(await lstat(dir)).isDirectory()) return null;
	for (const part of parts) {
		dir = join(dir, part);
		if (!(await lstat(dir)).isDirectory()) return null;
	}
	return dir;
}

// The launcher loads sibling scripts, native modules and lazy chunks. Bind names and bytes together.
async function payloadDigest(root: string, hash = digest) {
	const manifest = createHash("sha256");
	async function visit(dir: string) {
		for (const name of (await readdir(dir)).sort()) {
			if (dir === root && name === ".complete") continue;
			const file = join(dir, name);
			const stat = await lstat(file);
			if (stat.isDirectory()) await visit(file);
			else if (stat.isFile())
				manifest.update(
					JSON.stringify([relative(root, file), await hash(file)]),
				);
			else throw new AgentInstallError("archive");
		}
	}
	await visit(root);
	return manifest.digest("hex");
}

async function launchFiles(
	component: ComponentId,
	entry: string,
	args: string[],
) {
	const script = managedComponents[component].windowsNodeScript;
	if (!script || process.platform !== "win32") return { entry, args };
	const node = join(dirname(entry), "node.exe");
	const main = join(dirname(entry), script);
	if (!(await executable(node)) || !(await lstat(main)).isFile())
		throw new AgentInstallError("archive");
	return { entry: node, args: [main, ...args] };
}

async function verified(component: ComponentId, dir: string, hash = digest) {
	try {
		const parsed = marker.safeParse(
			JSON.parse(await readFile(join(dir, ".complete"), "utf8")),
		);
		if (!parsed.success) return false;
		const parts = parsed.data.entry.split(/[\\/]/);
		const parent = await installedDirectory(dir, parts.slice(0, -1));
		if (!parent) return false;
		const entry = join(parent, parts[parts.length - 1]);
		if (!(await executable(entry))) return false;
		const pathDirs: string[] = [];
		for (const path of parsed.data.pathDirs) {
			const folder = await installedDirectory(dir, path.split(/[\\/]/));
			if (!folder) return false;
			pathDirs.push(folder);
			for (const item of await readdir(folder, { withFileTypes: true })) {
				if (item.isDirectory()) continue;
				if (!(await executable(join(folder, item.name)))) return false;
			}
		}
		if ((await hash(entry)) !== parsed.data.entrySha256) return false;
		if (
			managedComponents[component].windowsNodeScript &&
			(!parsed.data.payloadSha256 ||
				(await payloadDigest(dir, hash)) !== parsed.data.payloadSha256)
		)
			return false;
		return {
			...(await launchFiles(component, entry, parsed.data.args)),
			pathDirs,
		};
	} catch (error) {
		if (error instanceof AgentInstallError && error.code === "archive")
			return false;
		if (absent(error) || error instanceof SyntaxError) return false;
		throw error;
	}
}

function shippedAdapterVersion(component: ComponentId) {
	const row = Object.values(HARNESS_REGISTRY).find(
		(item) => item.managed?.adapter === component,
	);
	return row?.adapterPackage ? shippedVersion(row.adapterPackage) : null;
}

async function children(dir: string) {
	try {
		return await readdir(dir, { withFileTypes: true });
	} catch (error) {
		if (absent(error)) return [];
		throw error;
	}
}

async function bytes(dir: string): Promise<number> {
	let total = 0;
	for (const item of await children(dir)) {
		const path = join(dir, item.name);
		if (item.isDirectory()) total += await bytes(path);
		if (item.isFile())
			total += (
				await lstat(path).catch((error) => {
					if (!absent(error)) throw error;
					return { size: 0 };
				})
			).size;
	}
	return total;
}

async function sweepOld(dir: string, prefix: string) {
	const cutoff = clock.now() - 3_600_000;
	for (const item of await children(dir)) {
		if (!item.isDirectory() || !item.name.startsWith(prefix)) continue;
		const path = join(dir, item.name);
		const info = await lstat(path).catch(() => null);
		if (info && info.mtimeMs < cutoff)
			await discard(path).catch(() => undefined);
	}
}

async function activate(dir: string, state: State) {
	const temp = join(dir, `.state-${randomUUID()}`);
	try {
		await writeFile(temp, JSON.stringify(state), { flag: "wx" });
		await rename(temp, join(dir, "state.json"));
	} finally {
		await rm(temp, { force: true });
	}
}

/** Makes `state` the selection; null leaves the component without a copy. */
async function select(dir: string, state: State | null) {
	if (state) await activate(dir, state);
	else await rm(join(dir, "state.json"), { force: true });
}

async function discardVersion(component: ComponentId, dir: string) {
	if (process.platform === "win32") {
		// Try the executable first so a sharing violation preserves its helpers and marker.
		const files = await verified(component, dir);
		if (files) await rm(files.entry, { force: true });
	}
	await discard(dir);
}

async function prune(component: ComponentId, dir: string, state: State | null) {
	for (const child of await children(dir)) {
		if (
			child.isDirectory() &&
			versionName.safeParse(child.name).success &&
			child.name !== state?.active &&
			child.name !== state?.previous
		)
			await discardVersion(component, join(dir, child.name)).catch(
				() => undefined,
			);
	}
}

interface Part {
	component: ComponentId;
	version: string;
}
/** Runs the activation, or holds it until nothing uses the copies it replaces. */
type Apply = (activate: () => Promise<void>) => Promise<void>;
interface Staged extends Part {
	dir: string;
	state: State | null | undefined;
	artifact: Artifact;
	args?: string[];
	staging: string;
	tmp: string;
	files: Awaited<ReturnType<typeof stageArtifact>>;
	launch: Awaited<ReturnType<typeof launchFiles>>;
}

/** Puts one staged copy in place; `undo` restores the folder and the selection it replaced. */
async function place(
	{ dir, version, staging, state }: Staged,
	signal?: AbortSignal,
) {
	const target = join(dir, version);
	const backup = join(dir, `.staging-${randomUUID()}`);
	const next = {
		active: version,
		previous:
			state?.active === version ? state.previous : (state?.active ?? null),
	};
	let saved = false;
	let moved = false;
	let active = false;
	async function undo() {
		if (active && state !== undefined) await select(dir, state);
		if (moved) await discard(target);
		if (saved) await rename(backup, target);
	}
	try {
		signal?.throwIfAborted();
		try {
			await rename(target, backup);
			saved = true;
		} catch (error) {
			if (!absent(error)) throw error;
		}
		await rename(staging, target);
		moved = true;
		signal?.throwIfAborted();
		await activate(dir, next);
		active = true;
	} catch (error) {
		await undo();
		throw error;
	}
	return { undo, next, backup: saved ? backup : null };
}

type EntryCache = Map<string, { key: string; hash: Promise<string> }>;

async function entryDigest(entry: string, cache: EntryCache) {
	const stat = await lstat(entry, { bigint: true });
	const key = [
		entry,
		stat.dev,
		stat.ino,
		stat.size,
		stat.mtimeNs,
		stat.ctimeNs,
	].join(":");
	const existing = cache.get(entry);
	if (existing?.key === key) return existing.hash;
	const hash = digest(entry);
	cache.set(entry, { key, hash });
	try {
		return await hash;
	} catch (error) {
		if (cache.get(entry)?.hash === hash) cache.delete(entry);
		throw error;
	}
}

export async function readLaunchCopies(
	paths: ReturnType<typeof homePaths>,
	cache: EntryCache = new Map(),
): Promise<LaunchCopies> {
	const copies: LaunchCopies = {};
	const activeFiles = new Set<string>();
	await Promise.all(
		components.map(async (component) => {
			const dir = paths.agentBin(component);
			try {
				const state = await readState(dir);
				if (state === undefined) copies[component] = null;
				if (!state) return;
				const files = await verified(
					component,
					join(dir, state.active),
					(entry) => {
						activeFiles.add(entry);
						return entryDigest(entry, cache);
					},
				);
				copies[component] = files ? { ...files, version: state.active } : null;
			} catch {
				copies[component] = null;
			}
		}),
	);
	for (const entry of cache.keys())
		if (!activeFiles.has(entry)) cache.delete(entry);
	return copies;
}

export class AgentInstallService {
	private readonly entryCache: EntryCache = new Map();
	private readonly latest = new Map<ComponentId, string>();
	private readonly newer = new Map<ComponentId, string[]>();
	private nextRefresh = 0;
	private refreshing?: Promise<void>;
	private readonly busy = new Set<ComponentId>();
	private readonly progress = new Map<ComponentId, Progress>();
	private readonly paths;
	constructor(private readonly options: InstallOptions) {
		this.paths = homePaths(
			{ PRISMALENS_HOME: options.home },
			process.platform,
			{ inspect: false },
		);
	}
	private async exclusive(
		component: ComponentId,
		task: (dir: string) => Promise<void>,
	) {
		if (!Object.hasOwn(managedComponents, component))
			throw new AgentInstallError("unavailable");
		if (this.busy.has(component)) throw new AgentInstallError("busy");
		this.busy.add(component);
		this.progress.delete(component);
		try {
			await task(this.paths.agentBin(component));
			this.progress.delete(component);
		} catch (error) {
			const code =
				error instanceof AgentInstallError ? error.code : "unavailable";
			if (code === "cancelled") this.progress.delete(component);
			else this.progress.set(component, { phase: "failed", error: code });
			throw error;
		} finally {
			this.busy.delete(component);
		}
	}

	readonly lifetime = once(() =>
		this.sweep().catch((error: unknown) =>
			new Logger(AgentInstallService.name).warn(
				`Could not sweep agent copies: ${String(error)}`,
			),
		),
	);

	refresh() {
		this.refreshing ??= this.checkChannels().finally(() => {
			this.refreshing = undefined;
		});
		return this.refreshing;
	}

	private async checkChannels() {
		const { channels } = this.options;
		if (
			!channels ||
			clock.now() < this.nextRefresh ||
			!(await channels.refresh())
		)
			return;
		this.nextRefresh = clock.now() + 3_600_000;
		await Promise.allSettled(
			components.map(async (component) => {
				const state = await readState(this.paths.agentBin(component));
				// The app ships an adapter, so its releases count from that one.
				const active = state?.active ?? shippedAdapterVersion(component);
				// From the older copy, so a rollback still finds what it can update to.
				const from =
					active && state?.previous && isNewer(active, state.previous)
						? state.previous
						: active;
				if (from) {
					const versions = await channels.newer(component, from);
					this.newer.set(component, versions);
					if (versions[0]) this.latest.set(component, versions[0]);
					else this.latest.delete(component);
					return;
				}
				const offer = await channels.newest(component);
				if (offer) this.latest.set(component, offer.version);
				else this.latest.delete(component);
			}),
		);
	}

	async compatibility() {
		return this.options.channels?.compatibility() ?? bundledAgentCompat;
	}

	launchCopies() {
		return readLaunchCopies(this.paths, this.entryCache);
	}

	/** An agent's program and adapter, as `versions` reads each. */
	async halves(agent: HarnessId) {
		const { managed } = HARNESS_REGISTRY[agent];
		if (!managed) throw new AgentInstallError("unavailable");
		const { cli, adapter } = managed;
		const own = adapter ? await this.options.ownVersions?.(agent) : undefined;
		return {
			cli: await this.versions(cli, own?.cli),
			adapter: adapter ? await this.versions(adapter, own?.adapter) : null,
		};
	}

	/** The versions on disk, the one that launches, and the releases newer than our copy, newest first. */
	private async versions(component: ComponentId, own?: string | null) {
		const state = await readState(this.paths.agentBin(component));
		const shipped = shippedAdapterVersion(component);
		const ours = state?.active ?? shipped;
		return {
			component,
			active: state?.active ?? null,
			previous: state?.previous ?? null,
			shipped,
			own: own !== undefined,
			runs: own === undefined ? ours : own,
			newer: (this.newer.get(component) ?? []).filter(
				(version) => ours && isNewer(version, ours),
			),
		};
	}

	/** The companion `harnessLaunch` picks: the managed copy when chosen, else Binary path, else PATH. */
	private async companionOf(component: ComponentId) {
		const found = Object.entries(HARNESS_REGISTRY).find(
			([, item]) => item.managed?.adapter === component,
		);
		const [id, row] = found ?? [];
		if (!id || !row?.managed || !row.companionBinary) return undefined;
		const launch = (await this.options.launchSettings?.(id as HarnessId)) ?? {};
		const copy =
			launch.source === "managed"
				? (await this.launchCopies())[row.managed.cli]
				: undefined;
		return (
			copy?.entry ??
			launch.binaryPath ??
			resolveOnPath(row.companionBinary) ??
			undefined
		);
	}

	phase(component: ComponentId) {
		return this.progress.get(component)?.phase;
	}

	async componentStatus(component: ComponentId) {
		const dir = this.paths.agentBin(component);
		const state = await readState(dir);
		return {
			active: state?.active ?? null,
			previous: state?.previous ?? null,
			newest: this.latest.get(component) ?? null,
			sizeOnDisk: await bytes(dir),
			...(this.progress.get(component) ?? { phase: "idle" as const }),
		};
	}
	async status() {
		const rows = await Promise.all(
			components.map(
				async (component) =>
					[component, await this.componentStatus(component)] as const,
			),
		);
		return Object.fromEntries(rows) as Record<
			ComponentId,
			(typeof rows)[number][1]
		>;
	}

	private get journal() {
		return join(this.paths.home, "tmp", "agent-pair.json");
	}

	/** Runs a change to several selections; one cut off by an exit is undone at the next start. */
	private async together(
		before: { component: ComponentId; state: State | null | undefined }[],
		change: () => Promise<void>,
	) {
		if (before.length < 2) return change();
		const entries: Journal = before.flatMap(({ component, state }) =>
			state === undefined ? [] : [{ component, state }],
		);
		await mkdir(dirname(this.journal), { recursive: true });
		const temp = `${this.journal}-${randomUUID()}`;
		await writeFile(temp, JSON.stringify(entries), { flag: "wx" });
		await rename(temp, this.journal);
		try {
			await change();
		} finally {
			await rm(this.journal, { force: true });
		}
	}

	private async recover() {
		const text = await readFile(this.journal, "utf8").catch((error) => {
			if (absent(error)) return null;
			throw error;
		});
		if (text === null) return;
		for (const { component, state } of journalSchema.parse(JSON.parse(text)))
			await select(this.paths.agentBin(component), state);
		await rm(this.journal, { force: true });
	}

	async sweep() {
		if (!this.busy.size) {
			await this.recover();
			await sweepOld(join(this.paths.home, "tmp"), "agents-");
		}
		for (const component of components) {
			if (this.busy.has(component)) continue;
			this.busy.add(component);
			try {
				const dir = this.paths.agentBin(component);
				await sweepOld(dir, ".staging-");
				const state = await readState(dir);
				if (state !== undefined) await prune(component, dir, state);
			} finally {
				this.busy.delete(component);
			}
		}
	}

	/** Holds every component, so a pair changes together or not at all. */
	private locked(
		[component, ...rest]: ComponentId[],
		task: () => Promise<void>,
	): Promise<void> {
		if (!component) return task();
		return this.exclusive(component, () => this.locked(rest, task));
	}

	/** `pair` is the other half of an agent and its adapter, installed in the same step. */
	install(
		component: ComponentId,
		version: string,
		signal?: AbortSignal,
		apply?: Apply,
		pair?: Part,
	) {
		const parts = [{ component, version }, ...(pair ? [pair] : [])];
		return this.locked(
			parts.map((part) => part.component),
			() => this.replace(parts, signal, apply),
		);
	}

	private async replace(parts: Part[], signal?: AbortSignal, apply?: Apply) {
		try {
			await this.attempt(parts, signal, apply);
		} catch (error) {
			const npm = parts.find(
				(part) => managedComponents[part.component].channel.kind === "npm",
			);
			if (
				!(error instanceof AgentInstallError) ||
				!["version", "qualification"].includes(error.code) ||
				!this.options.channels ||
				!npm
			)
				throw error;
			if (signal?.aborted) throw new AgentInstallError("cancelled");
			const fallback = await this.options.channels
				.resolve(npm.component, npm.version, true)
				.catch(() => null);
			if (signal?.aborted) throw new AgentInstallError("cancelled");
			if (!fallback) throw error;
			await this.attempt(parts, signal, apply, {
				component: npm.component,
				artifact: fallback,
			});
		}
	}

	private async attempt(
		parts: Part[],
		signal?: AbortSignal,
		apply?: Apply,
		fallback?: { component: ComponentId; artifact: Artifact },
	) {
		const scratch: string[] = [];
		const phase = (phase: Progress["phase"]) => {
			for (const { component } of parts)
				this.progress.set(component, { phase });
		};
		phase("downloading");
		try {
			const staged: Staged[] = [];
			for (const part of parts)
				staged.push(
					await this.stage(
						part,
						scratch,
						signal,
						fallback?.component === part.component
							? fallback.artifact
							: undefined,
					),
				);
			phase("checking");
			for (const item of staged) await this.check(item, staged, signal);
			const activateAll = () => this.activateAll(staged, signal);
			// A first install replaces nothing a run could hold.
			if (apply && staged.some(({ state }) => state?.active))
				await apply(activateAll);
			else await activateAll();
		} catch (error) {
			if (signal?.aborted) throw new AgentInstallError("cancelled", error);
			throw error;
		} finally {
			// A locked scratch directory can wait for the sweep. Keep the activation or refusal result.
			for (const dir of scratch) await discard(dir).catch(() => undefined);
		}
	}

	private async stage(
		{ component, version }: Part,
		scratch: string[],
		signal?: AbortSignal,
		fallback?: Artifact,
	): Promise<Staged> {
		if (!versionName.safeParse(version).success)
			throw new AgentInstallError("unavailable");
		const dir = this.paths.agentBin(component);
		const tmpRoot = join(this.paths.home, "tmp");
		signal?.throwIfAborted();
		const state = await readState(dir);
		const artifact =
			fallback ??
			(await (this.options.resolve?.(component, version) ??
				this.options.channels?.resolve(component, version)));
		if (!artifact) throw new AgentInstallError("unavailable");
		const args = artifact.kind === "archive" ? artifact.args : undefined;
		signal?.throwIfAborted();
		await mkdir(dir, { recursive: true });
		await mkdir(tmpRoot, { recursive: true });
		const staging = await mkdtemp(join(dir, ".staging-"));
		scratch.push(staging);
		const tmp = await mkdtemp(join(tmpRoot, "agents-"));
		scratch.push(tmp);
		const files = await stageArtifact(
			artifact,
			managedComponents[component],
			staging,
			tmp,
			signal,
		);
		signal?.throwIfAborted();
		const launch = await launchFiles(component, files.entry, args ?? []);
		return {
			component,
			version,
			dir,
			state,
			artifact,
			args,
			staging,
			tmp,
			files,
			launch,
		};
	}

	/** Qualifies one staged copy against what it will launch with: its staged pair, else today's. */
	private async check(item: Staged, staged: Staged[], signal?: AbortSignal) {
		const { component, version, artifact, args, staging, files, launch } = item;
		const entrySha256 = await digest(files.entry);
		const payloadSha256 = managedComponents[component].windowsNodeScript
			? await payloadDigest(staging)
			: undefined;
		const row = Object.values(HARNESS_REGISTRY).find(
			({ managed }) =>
				managed?.adapter &&
				(managed.cli === component || managed.adapter === component),
		)?.managed;
		const peer = staged.find((other) => other !== item)?.launch.entry;
		const isAdapter = row?.adapter === component;
		const companion = isAdapter
			? (peer ?? (await this.companionOf(component)))
			: undefined;
		const adapter =
			!isAdapter && row?.adapter
				? (peer ?? (await this.launchCopies())[row.adapter]?.entry)
				: undefined;
		try {
			await this.options.qualify({
				...(companion ? { companion } : {}),
				...(adapter ? { adapter } : {}),
				archiveUrl: artifact.kind === "archive" ? artifact.url : undefined,
				component,
				version,
				...files,
				signal,
				...(launch.entry !== files.entry
					? { ...launch, versionArgs: launch.args.slice(0, 1) }
					: { args }),
				tmp: item.tmp,
			});
		} catch (error) {
			const failure =
				error instanceof AgentInstallError
					? error
					: new AgentInstallError("qualification", error);
			// An adapter answers for its program.
			const speaks =
				isAdapter || !row?.adapter
					? item
					: staged.find((other) => other !== item);
			if (speaks)
				failure.release = {
					component: speaks.component,
					version: speaks.version,
				};
			throw failure;
		}
		signal?.throwIfAborted();
		const complete = {
			args,
			source: artifact.kind,
			...(artifact.kind === "npm"
				? { integrity: artifact.integrity }
				: { sha256: artifact.sha256 ?? null }),
			entrySha256,
			payloadSha256,
			installedAt: clock.date().toISOString(),
			entry: relative(staging, files.entry),
			pathDirs: files.pathDirs.map((folder) => relative(staging, folder)),
		};
		await writeFile(join(staging, ".complete"), JSON.stringify(complete), {
			flag: "wx",
		});
	}

	private async activateAll(staged: Staged[], signal?: AbortSignal) {
		const placed: Awaited<ReturnType<typeof place>>[] = [];
		await this.together(staged, async () => {
			try {
				for (const item of staged) placed.push(await place(item, signal));
			} catch (error) {
				for (const done of placed.reverse()) await done.undo();
				throw error;
			}
		});
		for (const [index, { component, dir }] of staged.entries()) {
			const { backup, next } = placed[index] ?? {};
			if (backup) await discard(backup).catch(() => undefined);
			if (next) await prune(component, dir, next).catch(() => undefined);
		}
	}

	/** `pair` rolls the other half back in the same step, to the built-in adapter when it has no `previous`. */
	rollback(
		component: ComponentId,
		expected?: State,
		pair?: { component: ComponentId; expected: State },
	) {
		const parts: { component: ComponentId; expected?: State }[] = [
			{ component, expected },
			...(pair ? [pair] : []),
		];
		return this.locked(
			parts.map((part) => part.component),
			async () => {
				const states: {
					component: ComponentId;
					dir: string;
					state: State;
					next: State | null;
				}[] = [];
				for (const part of parts) {
					const { component, expected } = part;
					const dir = this.paths.agentBin(component);
					const state = await readState(dir);
					if (
						expected &&
						(state?.active !== expected.active ||
							state.previous !== expected.previous)
					)
						throw new AgentInstallError("stale");
					if (state && part === pair && !state.previous) {
						states.push({ component, dir, state, next: null });
						continue;
					}
					if (
						!state?.previous ||
						!(await verified(component, join(dir, state.previous)))
					)
						throw new AgentInstallError("rollback");
					const next = { active: state.previous, previous: state.active };
					states.push({ component, dir, state, next });
				}
				const done: typeof states = [];
				await this.together(states, async () => {
					try {
						for (const item of states) {
							await select(item.dir, item.next);
							done.push(item);
						}
					} catch (error) {
						for (const { dir, state } of done) await activate(dir, state);
						throw error;
					}
				});
				for (const { component, dir, next } of states)
					if (!next) await prune(component, dir, null).catch(() => undefined);
			},
		);
	}
	repair(component: ComponentId) {
		return this.exclusive(component, async (dir) => {
			const state = await readState(dir);
			if (state === undefined) {
				const versions = (await children(dir)).filter(
					(item) =>
						item.isDirectory() && versionName.safeParse(item.name).success,
				);
				if (versions.length === 1 && versions[0])
					return this.replace([{ component, version: versions[0].name }]);
			}
			if (!state) throw new AgentInstallError("unavailable");
			const active = join(dir, state.active);
			if (await verified(component, active)) return;
			await this.replace([{ component, version: state.active }]);
		});
	}
	remove(component: ComponentId) {
		return this.exclusive(component, async (dir) => {
			await rm(join(dir, "state.json"), { force: true });
			await prune(component, dir, null);
			if (
				(await children(dir)).some(
					(item) =>
						item.isDirectory() && versionName.safeParse(item.name).success,
				)
			)
				throw new AgentInstallError("cleanup");
			await discard(dir);
		});
	}
}

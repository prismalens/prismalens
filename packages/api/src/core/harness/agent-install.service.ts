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
import { Logger } from "@nestjs/common";
import { probeAgent, probeVersion, shimTarget } from "@prismalens/agent-host";
import {
	bundledAgentCompat,
	type ComponentId,
	homePaths,
	managedComponents,
} from "@prismalens/config";
import {
	factMismatches,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/config/harness";
import {
	type AgentSource,
	type LaunchCopies,
	resolveOnPath,
	shippedAdapter,
} from "@prismalens/config/harness-selection";
import { rename, rm } from "@prismalens/config/held-files";
import { isolateCheck } from "@prismalens/engine";
import { z } from "zod";
import * as clock from "../clock.js";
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
		: row.adapterPackage && shippedAdapter(row.adapterPackage);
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

	async onModuleInit() {
		await this.sweep().catch((error: unknown) =>
			Logger.warn(
				`Could not sweep agent copies: ${String(error)}`,
				AgentInstallService.name,
			),
		);
	}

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
				const offer = await channels.newest(component, state?.active);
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

	/** The companion `harnessLaunch` picks: managed copy unless the source is own, Binary path, PATH. */
	private async companionOf(component: ComponentId) {
		const found = Object.entries(HARNESS_REGISTRY).find(
			([, item]) => item.managed?.adapter === component,
		);
		const [id, row] = found ?? [];
		if (!id || !row?.managed || !row.companionBinary) return undefined;
		const launch = (await this.options.launchSettings?.(id as HarnessId)) ?? {};
		const copy =
			launch.source === "own"
				? undefined
				: (await this.launchCopies())[row.managed.cli];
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

	async sweep() {
		if (!this.busy.size)
			await sweepOld(join(this.paths.home, "tmp"), "agents-");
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

	install(component: ComponentId, version: string, signal?: AbortSignal) {
		return this.exclusive(component, (dir) =>
			this.replace(dir, component, version, signal),
		);
	}

	private async replace(
		dir: string,
		component: ComponentId,
		version: string,
		signal?: AbortSignal,
	) {
		try {
			await this.attempt(dir, component, version, signal);
		} catch (error) {
			if (
				!(error instanceof AgentInstallError) ||
				!["version", "qualification"].includes(error.code) ||
				!this.options.channels ||
				managedComponents[component].channel.kind !== "npm"
			)
				throw error;
			if (signal?.aborted) throw new AgentInstallError("cancelled");
			const fallback = await this.options.channels
				.resolve(component, version, true)
				.catch(() => null);
			if (signal?.aborted) throw new AgentInstallError("cancelled");
			if (!fallback) throw error;
			await this.attempt(dir, component, version, signal, fallback);
		}
	}

	private async attempt(
		dir: string,
		component: ComponentId,
		version: string,
		signal?: AbortSignal,
		fallback?: Artifact,
	) {
		if (!versionName.safeParse(version).success)
			throw new AgentInstallError("unavailable");
		const tmpRoot = join(this.paths.home, "tmp");
		this.progress.set(component, { phase: "downloading" });
		let staging: string | undefined;
		let tmp: string | undefined;
		try {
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
			staging = await mkdtemp(join(dir, ".staging-"));
			tmp = await mkdtemp(join(tmpRoot, "agents-"));
			const files = await stageArtifact(
				artifact,
				managedComponents[component],
				staging,
				tmp,
				signal,
			);
			signal?.throwIfAborted();
			this.progress.set(component, { phase: "checking" });
			const entrySha256 = await digest(files.entry);
			const payloadSha256 = managedComponents[component].windowsNodeScript
				? await payloadDigest(staging)
				: undefined;
			const launch = await launchFiles(component, files.entry, args ?? []);
			const companion = await this.companionOf(component);
			try {
				await this.options.qualify({
					...(companion ? { companion } : {}),
					archiveUrl: artifact.kind === "archive" ? artifact.url : undefined,
					component,
					version,
					...files,
					signal,
					...(launch.entry !== files.entry
						? { ...launch, versionArgs: launch.args.slice(0, 1) }
						: { args }),
					tmp,
				});
			} catch (error) {
				if (error instanceof AgentInstallError) throw error;
				throw new AgentInstallError("qualification", error);
			}
			signal?.throwIfAborted();
			const stagedRoot = staging;
			const complete = {
				args,
				source: artifact.kind,
				...(artifact.kind === "npm"
					? { integrity: artifact.integrity }
					: { sha256: artifact.sha256 ?? null }),
				entrySha256,
				payloadSha256,
				installedAt: clock.date().toISOString(),
				entry: relative(stagedRoot, files.entry),
				pathDirs: files.pathDirs.map((folder) => relative(stagedRoot, folder)),
			};
			await writeFile(join(staging, ".complete"), JSON.stringify(complete), {
				flag: "wx",
			});
			const target = join(dir, version);
			const backup = join(dir, `.staging-${randomUUID()}`);
			const next = {
				active: version,
				previous:
					state?.active === version ? state.previous : (state?.active ?? null),
			};
			signal?.throwIfAborted();
			let saved = false;
			try {
				await rename(target, backup);
				saved = true;
			} catch (error) {
				if (!absent(error)) throw error;
			}
			let moved = false;
			try {
				await rename(staging, target);
				moved = true;
				signal?.throwIfAborted();
				await activate(dir, next);
			} catch (error) {
				if (moved) await discard(target);
				if (saved) await rename(backup, target);
				throw error;
			}
			if (saved) await discard(backup).catch(() => undefined);
			await prune(component, dir, next).catch(() => undefined);
		} catch (error) {
			if (signal?.aborted) throw new AgentInstallError("cancelled", error);
			throw error;
		} finally {
			// A locked scratch directory can wait for the sweep. Keep the activation or refusal result.
			if (staging) await discard(staging).catch(() => undefined);
			if (tmp) await discard(tmp).catch(() => undefined);
		}
	}

	rollback(
		component: ComponentId,
		expected?: { active: string; previous: string },
	) {
		return this.exclusive(component, async (dir) => {
			const state = await readState(dir);
			if (
				expected &&
				(state?.active !== expected.active ||
					state.previous !== expected.previous)
			)
				throw new AgentInstallError("stale");
			if (!state?.previous) throw new AgentInstallError("rollback");
			if (!(await verified(component, join(dir, state.previous))))
				throw new AgentInstallError("rollback");
			await activate(dir, { active: state.previous, previous: state.active });
		});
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
					return this.replace(dir, component, versions[0].name);
			}
			if (!state) throw new AgentInstallError("unavailable");
			const active = join(dir, state.active);
			if (await verified(component, active)) return;
			await this.replace(dir, component, state.active);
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

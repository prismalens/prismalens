// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import {
	type ComponentId,
	homePaths,
	managedComponents,
} from "@prismalens/config";
import { z } from "zod";
import * as clock from "../clock.js";
import {
	AgentInstallError,
	type Artifact,
	digest,
	stageArtifact,
} from "./agent-artifact.js";

export { AgentInstallError };

export interface StagedAgent {
	component: ComponentId;
	version: string;
	entry: string;
	pathDirs: string[];
	env: Record<string, string>;
	signal?: AbortSignal;
}

interface InstallOptions {
	home: string;
	resolve: (component: ComponentId, version: string) => Promise<Artifact>;
	qualify: (staged: StagedAgent) => Promise<void>;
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
	entrySha256: z.string().regex(/^[a-f0-9]{64}$/),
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
	rm(path, { recursive: true, force: true, maxRetries: 2 });
function absent(error: unknown) {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readState(dir: string): Promise<State | null> {
	try {
		return stateSchema.parse(
			JSON.parse(await readFile(join(dir, "state.json"), "utf8")),
		);
	} catch (error) {
		if (absent(error)) return null;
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

async function verified(dir: string) {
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
		for (const path of parsed.data.pathDirs) {
			const folder = await installedDirectory(dir, path.split(/[\\/]/));
			if (!folder) return false;
			for (const item of await readdir(folder, { withFileTypes: true })) {
				if (item.isDirectory()) continue;
				if (!(await executable(join(folder, item.name)))) return false;
			}
		}
		return (await digest(entry)) === parsed.data.entrySha256;
	} catch (error) {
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

async function prune(dir: string, state: State) {
	for (const child of await readdir(dir, { withFileTypes: true })) {
		if (
			child.isDirectory() &&
			versionName.safeParse(child.name).success &&
			child.name !== state.active &&
			child.name !== state.previous
		)
			await discard(join(dir, child.name)).catch(() => undefined);
	}
}

export class AgentInstallService {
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

	async status() {
		const rows = await Promise.all(
			components.map(async (component) => {
				const dir = this.paths.agentBin(component);
				const state = await readState(dir);
				return [
					component,
					{
						active: state?.active ?? null,
						previous: state?.previous ?? null,
						newest: null,
						sizeOnDisk: await bytes(dir),
						...(this.progress.get(component) ?? { phase: "idle" as const }),
					},
				] as const;
			}),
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
				if (state) await prune(dir, state);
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
		if (!versionName.safeParse(version).success)
			throw new AgentInstallError("unavailable");
		const tmpRoot = join(this.paths.home, "tmp");
		this.progress.set(component, { phase: "downloading" });
		let staging: string | undefined;
		let tmp: string | undefined;
		try {
			signal?.throwIfAborted();
			const state = await readState(dir);
			const artifact = await this.options.resolve(component, version);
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
			try {
				await this.options.qualify({ component, version, ...files, signal });
			} catch (error) {
				if (error instanceof AgentInstallError) throw error;
				throw new AgentInstallError("qualification", error);
			}
			signal?.throwIfAborted();
			const stagedRoot = staging;
			const complete = {
				source: artifact.kind,
				...(artifact.kind === "npm"
					? { integrity: artifact.integrity }
					: { sha256: artifact.sha256 ?? null }),
				entrySha256,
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
			await prune(dir, next).catch(() => undefined);
		} catch (error) {
			if (signal?.aborted) throw new AgentInstallError("cancelled", error);
			throw error;
		} finally {
			if (staging) await discard(staging);
			if (tmp) await discard(tmp);
		}
	}

	rollback(component: ComponentId) {
		return this.exclusive(component, async (dir) => {
			const state = await readState(dir);
			if (!state?.previous) throw new AgentInstallError("rollback");
			if (!(await verified(join(dir, state.previous))))
				throw new AgentInstallError("rollback");
			await activate(dir, { active: state.previous, previous: state.active });
		});
	}
	repair(component: ComponentId) {
		return this.exclusive(component, async (dir) => {
			const state = await readState(dir);
			if (!state) throw new AgentInstallError("unavailable");
			const active = join(dir, state.active);
			if (await verified(active)) return;
			await this.replace(dir, component, state.active);
		});
	}
	remove(component: ComponentId) {
		return this.exclusive(component, discard);
	}
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long a chunk waits for an unreachable server before the page offers Reload. */
export const CHUNK_DEADLINE_MS = 120_000;
const RELOAD_KEY = "prismalens:chunk-reload";
/** A second reload this soon after the first means the build is not what broke the load. */
const RELOAD_GUARD_MS = 60_000;

/** A chunk that could not load: the page offers Reload instead of its crash notice. */
export class ChunkUnavailable extends Error {
	override name = "ChunkUnavailable";
}

export function isChunkUnavailable(error: unknown): error is ChunkUnavailable {
	return error instanceof Error && error.name === "ChunkUnavailable";
}

/** The browser's words for a chunk or stylesheet it could not fetch; a module's own error is not one. */
const FETCH_FAILED =
	/dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export interface ChunkEnv {
	/** Whether PrismaLens answers at all, whatever the status. */
	reachable(): Promise<boolean>;
	reload(): void;
	sleep(ms: number): Promise<void>;
	now(): number;
	storage: Pick<Storage, "getItem" | "setItem"> | null;
}

/**
 * Loads a chunk across a restart (#1334 L3). While PrismaLens is unreachable it tries again,
 * 0.5 s doubling to 5 s apart. A server that answers while the chunk still fails runs a new
 * build, whose chunks have new names: the page reloads once.
 */
export function chunkLoader(env: ChunkEnv) {
	const reloadOnce = () => {
		try {
			if (!env.storage) return false;
			const last = Number(env.storage.getItem(RELOAD_KEY) ?? 0);
			if (env.now() - last < RELOAD_GUARD_MS) return false;
			env.storage.setItem(RELOAD_KEY, String(env.now()));
		} catch {
			return false;
		}
		env.reload();
		return true;
	};
	return async <T>(attempt: () => Promise<T>): Promise<T> => {
		const start = env.now();
		let answered = false;
		for (let wait = 500; ; wait = Math.min(wait * 2, 5_000)) {
			try {
				return await attempt();
			} catch (error) {
				if (!FETCH_FAILED.test(String((error as Error)?.message))) throw error;
				if (await env.reachable()) {
					// The server may have come back between the failure and the probe.
					if (!answered) {
						answered = true;
						continue;
					}
					if (reloadOnce()) return new Promise<never>(() => {});
					throw new ChunkUnavailable(
						"PrismaLens restarted with a new version and this part could not load.",
					);
				}
				answered = false;
				if (env.now() - start >= CHUNK_DEADLINE_MS)
					throw new ChunkUnavailable(
						"PrismaLens could not be reached to load this part of the page.",
					);
				await env.sleep(wait);
			}
		}
	};
}

/** The browser's loader; the build routes every dynamic import through it (vite.config.ts). */
export function installChunkLoader(): void {
	let storage: ChunkEnv["storage"] = null;
	try {
		storage = window.sessionStorage;
	} catch {}
	(globalThis as { __plChunkLoad?: unknown }).__plChunkLoad = chunkLoader({
		reachable: () =>
			fetch("/", {
				method: "HEAD",
				cache: "no-store",
				signal: AbortSignal.timeout(3_000),
			}).then(
				() => true,
				() => false,
			),
		reload: () => window.location.reload(),
		sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
		now: () => Date.now(),
		storage,
	});
}

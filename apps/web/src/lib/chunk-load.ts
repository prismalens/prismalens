// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long a chunk waits for an unreachable server before the page offers Reload. */
export const CHUNK_DEADLINE_MS = 120_000;
/** How long a file may keep failing while PrismaLens answers: nothing is restarting, so waiting longer is a blank page. */
const FILE_DEADLINE_MS = 15_000;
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

/** What PrismaLens serves now, against the build this page loaded. */
export type Build = "unreachable" | "same" | "new";

export interface ChunkEnv {
	build(): Promise<Build>;
	reload(): void;
	sleep(ms: number): Promise<void>;
	/** Resolves once, `ms` from now: the deadline for an import that never settles. */
	after(ms: number): Promise<void>;
	now(): number;
	storage: Pick<Storage, "getItem" | "setItem"> | null;
}

/**
 * Loads a chunk across a restart (#1334 L3). It tries again, 0.5 s doubling to 5 s apart, while
 * PrismaLens is unreachable, and for a short while when it answers with this same build. A new
 * build renamed its chunks: the page reloads once.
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
	const unreachable = () =>
		new ChunkUnavailable(
			"PrismaLens could not be reached to load this part of the page.",
		);
	return async <T>(attempt: () => Promise<T>): Promise<T> => {
		const start = env.now();
		// A request the server never answers hangs the import; the deadline still ends it.
		const deadline = env.after(CHUNK_DEADLINE_MS).then(() => {
			throw unreachable();
		});
		const bounded = <V>(p: Promise<V>) => Promise.race([p, deadline]);
		let answeredSince: number | null = null;
		for (let wait = 500; ; wait = Math.min(wait * 2, 5_000)) {
			try {
				return await bounded(attempt());
			} catch (error) {
				if (isChunkUnavailable(error)) throw error;
				if (!FETCH_FAILED.test(String((error as Error)?.message))) throw error;
				const build = await bounded(env.build());
				if (build === "new") {
					if (reloadOnce()) return new Promise<never>(() => {});
					throw new ChunkUnavailable(
						"PrismaLens was updated and this part of the page could not load.",
					);
				}
				if (env.now() - start >= CHUNK_DEADLINE_MS) throw unreachable();
				answeredSince = build === "same" ? (answeredSince ?? env.now()) : null;
				if (
					answeredSince !== null &&
					env.now() - answeredSince >= FILE_DEADLINE_MS
				)
					throw new ChunkUnavailable(
						"PrismaLens answers, but this part of the page could not load.",
					);
				await bounded(env.sleep(wait));
			}
		}
	};
}

const ENTRY = /\/assets\/index-[\w-]+\.js/;
/** PrismaLens's own inline shell script (lib/first-paint.ts); a maintenance page has none. */
const SHELL = "window.__plEarly";

/**
 * What `/` serves, against this page's entry chunk. Only PrismaLens's own shell is a build:
 * a proxy's maintenance page answers 200 too, and reloading onto it loses the page.
 */
export function buildOf(html: string, entry: string | null): Build {
	if (!entry) return "same";
	if (!html.includes(SHELL)) return "unreachable";
	if (html.includes(entry)) return "same";
	return ENTRY.test(html) ? "new" : "unreachable";
}

/** The browser's loader; the build routes every dynamic import through it (vite.config.ts). */
export function installChunkLoader(): void {
	let storage: ChunkEnv["storage"] = null;
	try {
		storage = window.sessionStorage;
	} catch {}
	// The entry chunk's hashed name marks the build; a page without one (dev) never reloads.
	const entry = document
		.querySelector('script[type="module"][src*="/assets/index-"]')
		?.getAttribute("src");
	(globalThis as { __plChunkLoad?: unknown }).__plChunkLoad = chunkLoader({
		build: () =>
			fetch("/", { cache: "no-store", signal: AbortSignal.timeout(3_000) })
				// An error page is not a build: only the app's own index counts.
				.then((r) => (r.ok ? r.text() : Promise.reject(r.status)))
				.then(
					(html) => buildOf(html, entry ?? null),
					(): Build => "unreachable",
				),
		reload: () => window.location.reload(),
		sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
		after: (ms) => new Promise((r) => setTimeout(r, ms)),
		now: () => Date.now(),
		storage,
	});
}

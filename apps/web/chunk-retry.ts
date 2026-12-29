// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Plugin } from "vite";

/** Vite's module that every built dynamic import, CSS preloads included, goes through. */
export const PRELOAD_HELPER = "\0vite/preload-helper.js";
const EXPORT = "export const __vitePreload = ";

/**
 * Hands each dynamic import to the page's chunk loader (src/lib/chunk-load.ts), so a
 * restart or an upgrade never leaves a part of the page broken (#1334 L3).
 */
export function chunkRetry(): Plugin {
	return {
		name: "prismalens:chunk-retry",
		enforce: "post",
		transform(code, id) {
			if (id !== PRELOAD_HELPER) return null;
			if (!code.includes(EXPORT))
				throw new Error(
					"chunk-retry: Vite's preload helper changed shape; update chunk-retry.ts (#1334)",
				);
			return {
				code: `${code.replace(EXPORT, "const __vitePreloadOnce = ")}\nexport const __vitePreload = (baseModule, deps, importerUrl) => (globalThis.__plChunkLoad ?? ((load) => load()))(() => __vitePreloadOnce(baseModule, deps, importerUrl));`,
				map: null,
			};
		},
	};
}

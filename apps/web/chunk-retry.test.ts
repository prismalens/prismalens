// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { chunkRetry, PRELOAD_HELPER } from "./chunk-retry.ts";

const transform = (code: string, id: string) =>
	(chunkRetry().transform as (c: string, i: string) => { code: string } | null)(code, id);

const HELPER =
	"const scriptRel = 'modulepreload';export const __vitePreload = function preload(baseModule, deps, importerUrl) { return baseModule() }";

it("routes Vite's preload helper, every dynamic import's way in, through the page's chunk loader (#1334 L3)", async () => {
	const out = transform(HELPER, PRELOAD_HELPER);
	expect(out?.code).toBe(
		"const scriptRel = 'modulepreload';const __vitePreloadOnce = function preload(baseModule, deps, importerUrl) { return baseModule() }\n" +
			"export const __vitePreload = (baseModule, deps, importerUrl) => (globalThis.__plChunkLoad ?? ((load) => load()))(() => __vitePreloadOnce(baseModule, deps, importerUrl));",
	);
	const mod = await import(`data:text/javascript,${encodeURIComponent(out?.code ?? "")}`);
	(globalThis as { __plChunkLoad?: unknown }).__plChunkLoad = async (load: () => Promise<string>) =>
		`via loader: ${await load()}`;
	try {
		await expect(mod.__vitePreload(async () => "PopoverImpl")).resolves.toBe("via loader: PopoverImpl");
	} finally {
		delete (globalThis as { __plChunkLoad?: unknown }).__plChunkLoad;
	}
});

it("leaves every other module alone", () => {
	expect(transform(HELPER, "/src/main.tsx")).toBeNull();
});

it("fails the build when Vite's helper no longer has the shape it wraps", () => {
	expect(() => transform("export function __vitePreload() {}", PRELOAD_HELPER)).toThrow(
		"chunk-retry: Vite's preload helper changed shape; update chunk-retry.ts (#1334)",
	);
});

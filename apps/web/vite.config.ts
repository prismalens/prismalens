// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { firstPaintChunks } from "./chunk-plan.ts";
import { chunkRetry } from "./chunk-retry.ts";
import { devPair } from "./dev-pair.ts";
import { apiProxy } from "./dev-proxy.ts";
import { firstPaintReport } from "./first-paint-report.ts";
import { htmlFirstFrame } from "./html-first-frame.ts";
import { iconImports } from "./icon-imports.ts";
import { pinFields } from "./pin-fields.ts";
import { thirdPartyNotices } from "./third-party-notices.ts";

/**
 * Overridable so an e2e run (or a second worktree) can take a free port instead
 * of fighting the dev stack for 3000. Default is unchanged.
 *
 * Validated rather than coerced: `Number("")` and `Number("nope")` would hand
 * Vite `0`/`NaN`, and it would then bind a RANDOM port and carry on. Every
 * later failure would point at the wrong thing.
 */
function resolveDevPort(): number {
	const raw = process.env.PRISMALENS_FRONTEND_PORT;
	if (raw === undefined || raw === "") return 3000;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(
			`PRISMALENS_FRONTEND_PORT must be an integer between 1 and 65535, got "${raw}"`,
		);
	}
	return port;
}

const API_ORIGIN = `${process.env.PRISMALENS_PROTOCOL || "http"}://${process.env.PRISMALENS_HOST || "localhost"}:${process.env.PRISMALENS_PORT || "3001"}`;

export default defineConfig({
	// e2e runs one Vite per worker, each with its own cache (playwright.config.ts).
	cacheDir: process.env.PRISMALENS_VITE_CACHE_DIR,
	resolve: { tsconfigPaths: true },
	build: {
		// The CLI and desktop packs take this folder whole; dist/ beside it holds build reports.
		outDir: "dist/client",
		emptyOutDir: true,
		rolldownOptions: {
			// A barrel's unused re-exports stay out of the graph, so the chunk plan's walk from the
			// shell no longer reaches every contracts module through `@prismalens/wire/contracts` (#1130).
			experimental: { lazyBarrel: true },
			output: {
				// React in its own chunk: it changes least, so a returning browser keeps it cached
				// across upgrades. The rest of a first paint is a shell and a page (chunk-plan.ts).
				codeSplitting: {
					groups: [
						{
							name: "react",
							priority: 4,
							test: /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|react-dom|scheduler)[\\/]/,
						},
						...firstPaintChunks([
							// The signed-in layout renders on every page.
							{
								name: "shell",
								root: /[\\/]routes[\\/]_authenticated\.tsx\?tsr-split=component$/,
							},
							{
								name: "home",
								root: /[\\/]_authenticated[\\/]new\.tsx\?tsr-split=component$/,
							},
							{
								name: "thread",
								root: /[\\/]threads[\\/]\$id\.tsx\?tsr-split=component$/,
							},
							// Home's composer and the settings pages share the registry with the thread page.
							{
								name: "late",
								late: true,
								root: /[\\/]components[\\/](?:home[\\/]HomeComposer|settings[\\/][A-Z]\w+|usage[\\/]UsageView)\.tsx$|[\\/]settings[\\/]index\.tsx\?tsr-split=component$/,
							},
						]),
					],
				},
			},
		},
	},
	server: {
		port: resolveDevPort(),
		// An e2e worker's first gallery visit compiled its whole graph cold, past the 15 s
		// first-paint wait (#1335); e2e stacks compile it at start instead.
		warmup: process.env.PRISMALENS_VITE_CACHE_DIR
			? {
					clientFiles: [
						"./src/routes/*design.tsx",
						"./src/design/gallery*.tsx",
					],
				}
			: undefined,
		proxy: {
			// Proxy API calls to backend in development (and `vite preview`, which inherits this)
			"/api": apiProxy(API_ORIGIN),
			// Proxy health endpoint (excluded from /api prefix in backend)
			"/health": apiProxy(API_ORIGIN),
		},
	},
	plugins: [
		devPair({ apiOrigin: API_ORIGIN }),
		iconImports(),
		pinFields(),
		chunkRetry(),
		tanstackRouter({
			target: "react",
			autoCodeSplitting: true,
			// A test beside a route is not a route; the generator warns on each one (#1372).
			routeFileIgnorePattern: "\\.test\\.tsx?$",
		}),
		htmlFirstFrame(),
		viteReact(),
		// The React Compiler memoises components and hooks; "use no memo" at the top of a file opts it out.
		babel({ presets: [reactCompilerPreset()] }),
		tailwindcss(),
		firstPaintReport(fileURLToPath(new URL("./dist", import.meta.url))),
		thirdPartyNotices({ generated: ["tailwindcss", "tailwindcss-animate"] }),
	],
	// Environment variables
	define: {
		"process.env.NEXT_PUBLIC_DASHBOARD_URL": JSON.stringify(
			process.env.PRISMALENS_PUBLIC_URL || "http://localhost:3000",
		),
	},
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync } from "node:fs";
import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";
import { stalledFiles } from "../../scripts/lib/stalled-files-reporter.mjs";

/**
 * Coverage floors (docs/contributing/testing.md, #1206): a ratchet, never a target.
 * A per-file entry below guards a module that already has its tests; a new module needs none.
 */
/**
 * Package floor = the coverage this package ACTUALLY had when the gate was first
 * wired into CI (#58's policy was written but never run, so the old numbers were
 * aspirational, not real). It is a RATCHET, not a target: raise it as coverage
 * improves, never lower it to make a red build pass.
 */
const PACKAGE_FLOOR = {
	statements: 46,
	branches: 41,
	functions: 39,
	lines: 45,
};

/** The host browser's seams (#1061), measured with its scenario: raise as the unit tests grow. */
const BROWSER_SEAM_THRESHOLD = {
	statements: 80,
	branches: 70,
	functions: 55,
	lines: 80,
};
const NEW_CODE_THRESHOLD = {
	statements: 80,
	branches: 80,
	functions: 80,
	lines: 80,
};

/** Branchy seams whose remaining branches a scenario walks (#1024); raise as unit cases land. */
const COMPOSER_SEAM_THRESHOLD = {
	statements: 80,
	branches: 70,
	functions: 75,
	lines: 80,
};
/** The former CLI package's floor, held over its directory. */
const CLI_FLOOR = {
	statements: 26,
	branches: 17,
	functions: 48,
	lines: 26,
};

/** One entry per file, so one well-covered module cannot mask a thin one. */
const MIGRATOR_FLOORS = Object.fromEntries(
	readdirSync(new URL("./src/store/migrator/", import.meta.url))
		.filter((f) => f !== "index.ts" && !f.endsWith(".test.ts"))
		.map((f) => [`src/store/migrator/${f}`, NEW_CODE_THRESHOLD]),
);

// NestJS relies on `emitDecoratorMetadata` for constructor injection. Vitest's
// default esbuild transform does not emit decorator metadata, so transform the
// TypeScript with SWC (the same toolchain Nest's own build uses).
export default defineConfig({
	plugins: [
		swc.vite({
			module: { type: "es6" },
		}),
		// A run that goes quiet names the files still running, before a job's time limit ends it (#1372).
		stalledFiles(),
	],
	test: {
		// CI fails a test that spends over VITEST_TIMEOUT_BUDGET of its timeout here (#1085).
		...(process.env.VITEST_TIMEOUT_BUDGET
			? {
					reporters: [
						"default",
						"../../scripts/lib/timeout-budget-reporter.mjs",
					],
				}
			: {}),
		globals: true,
		environment: "node",
		globalSetup: ["../../vitest.home.global.mts"],
		root: "./",
		// Two sizes by file name (#1154): `*.spec.ts` is small, `*.int.spec.ts` medium.
		projects: [
			{
				extends: true,
				test: {
					name: "small",
					include: ["src/**/*.spec.ts", "test/**/*.spec.ts"],
					exclude: ["**/*.int.spec.ts", "**/node_modules/**"],
					setupFiles: [
						"../../vitest.home.setup.mts",
						"./vitest.home.setup.ts",
						"./vitest.small.setup.ts",
					],
					// Without this a node:timers or node:timers/promises sleep stays real.
					fakeTimers: { fakeNodeBuiltins: true },
					testTimeout: 1_000,
				},
			},
			// The former packages' own suites (`*.test.ts`), which had no Nest setup and no 1s budget.
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.test.ts"],
					exclude: ["src/store/**", "**/node_modules/**"],
					setupFiles: ["../../vitest.home.setup.mts"],
				},
			},
			// Tests beside the developer scripts and the Prisma config.
			{
				extends: true,
				test: {
					name: "scripts",
					include: ["scripts/engine/**/*.test.ts"],
					setupFiles: ["../../vitest.home.setup.mts"],
				},
			},
			{
				extends: true,
				test: {
					name: "database",
					include: [
						"src/store/**/*.test.ts",
						"scripts/db/**/*.test.ts",
						"prisma.config.test.ts",
					],
					setupFiles: ["../../vitest.home.setup.mts"],
					// Cold-start migrations under CPU oversubscription blew the defaults (#550, #548).
					hookTimeout: 120_000,
					testTimeout: 20_000,
				},
			},
			{
				extends: true,
				test: {
					name: "medium",
					include: ["src/**/*.int.spec.ts", "test/**/*.int.spec.ts"],
					globalSetup: [
						"../../vitest.home.global.mts",
						"./vitest.medium.global-setup.ts",
					],
					setupFiles: ["../../vitest.home.setup.mts", "./vitest.home.setup.ts"],
				},
			},
		],
		coverage: {
			provider: "v8",
			reporter: ["text", "lcov", "html"],
			reportsDirectory: "coverage",
			include: ["src/**/*.ts"],
			exclude: [
				"src/**/*.spec.ts",
				"src/**/*.interface.ts",
				"src/**/*.type.ts",
				"src/**/index.ts",
				"src/**/dto/**",
			],
			thresholds: {
				...PACKAGE_FLOOR,
				...MIGRATOR_FLOORS,
				"src/cli/**": CLI_FLOOR,
				"src/cli/update-notice.ts": NEW_CODE_THRESHOLD,
				// #1101 categories 3 and 4: attention rules and presence leases
				"src/threads/attention/attention-rules.ts": NEW_CODE_THRESHOLD,
				"src/threads/attention/presence.ts": NEW_CODE_THRESHOLD,
				// #1101 categories 17-18: the Usage view and keyboard remaps
				"src/agents/usage/**": NEW_CODE_THRESHOLD,
				// #1101 categories 12-14: the thread window, find and the resumable stream
				"src/threads/runs/thread-window/**": NEW_CODE_THRESHOLD,
				// #1024 surface F: PR status, cron and the thread lifecycle
				"src/threads/pr-feed.service.ts": NEW_CODE_THRESHOLD,
				"src/threads/settled.ts": NEW_CODE_THRESHOLD,
				"src/threads/thread-lifecycle.service.ts": NEW_CODE_THRESHOLD,
				"src/automation/cron/cron.service.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/cron.ts": NEW_CODE_THRESHOLD,
				// #1061: the host browser's agent tools
				"src/transport/gateway/tools/browser.ts": BROWSER_SEAM_THRESHOLD,
				// #724 and #1024 E
				"src/host/settings/update.service.ts": NEW_CODE_THRESHOLD,
				"src/host/settings/update-handoff.ts": NEW_CODE_THRESHOLD,
				"src/host/settings/diagnostics.service.ts": NEW_CODE_THRESHOLD,
				"src/bootstrap/lifecycle/admission.service.ts": NEW_CODE_THRESHOLD,
				"src/threads/images/image-fetch.ts": NEW_CODE_THRESHOLD,
				"src/threads/images/images.service.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/repo-icon-scan.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/repository-icon.service.ts":
					NEW_CODE_THRESHOLD,
				"src/integrations/api/host-repositories.service.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/stream-relay.service.ts": NEW_CODE_THRESHOLD,
				"src/agents/harness/harness.service.ts": NEW_CODE_THRESHOLD,
				"src/agents/harness/repo-source.service.ts": NEW_CODE_THRESHOLD,
				"src/agents/harness/git-*.ts": NEW_CODE_THRESHOLD,
				"src/integrations/api/git-credential.service.ts": NEW_CODE_THRESHOLD,
				"src/integrations/api/host-token.ts": NEW_CODE_THRESHOLD,
				// #1122: the code-host adapters count with the module they moved out of
				"src/threads/{*,code-hosts/*}.ts": NEW_CODE_THRESHOLD,
				"src/threads/composer/drafts.service.ts": NEW_CODE_THRESHOLD,
				"src/threads/references/ranking.ts": NEW_CODE_THRESHOLD,
				"src/threads/references/file-list.ts": NEW_CODE_THRESHOLD,
				"src/threads/references/records.provider.ts": COMPOSER_SEAM_THRESHOLD,
				"src/threads/references/references.service.ts": COMPOSER_SEAM_THRESHOLD,
				"src/threads/asks/asks.service.ts": COMPOSER_SEAM_THRESHOLD,
				"src/transport/openapi/build-spec.ts": NEW_CODE_THRESHOLD,
				"src/automation/wakes/*.ts": NEW_CODE_THRESHOLD,
				"src/projects/run-workspaces/editors.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/project-scripts.ts": NEW_CODE_THRESHOLD,
				"src/threads/dispatch/checkout-lease.ts": NEW_CODE_THRESHOLD,
				"src/threads/dispatch/checkout-status.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/run-scope.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/attachments.service.ts": NEW_CODE_THRESHOLD,
				"src/agents/harness/ready-harness.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/worktree-changes.ts": NEW_CODE_THRESHOLD,
				// #1101 category 16: turn snapshots, diff scopes and revert
				"src/threads/runs/worktree-snapshots.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/worktree-scopes.ts": NEW_CODE_THRESHOLD,
				"src/threads/thread-titles.ts": NEW_CODE_THRESHOLD,
				"src/agents/harness/thread-namer.service.ts": NEW_CODE_THRESHOLD,
				"src/shared/utils/literal-like.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/serves.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/folder-browser.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/native-folder-dialog.ts": NEW_CODE_THRESHOLD,
				"src/host/access/host.ts": NEW_CODE_THRESHOLD,
				"src/projects/repositories/start-git.ts": NEW_CODE_THRESHOLD,
				"src/threads/dispatch/folder-lock.ts": NEW_CODE_THRESHOLD,
				"src/automation/schedules/allowed-asks.ts": NEW_CODE_THRESHOLD,
				"src/threads/tree/*.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/thread-tree.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/propose.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/tool-asks.service.ts": NEW_CODE_THRESHOLD,
				"src/threads/runs/subagent-sessions.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/asks.ts": NEW_CODE_THRESHOLD,
				"src/threads/references/work-items.provider.ts": NEW_CODE_THRESHOLD,
				"src/transport/gateway/tools/watches.ts": NEW_CODE_THRESHOLD,
			},
			// A CI shard sees part of the suite; the merge of the shards holds the floors.
			...(process.env.VITEST_SHARDED ? { thresholds: undefined } : {}),
		},
	},
});

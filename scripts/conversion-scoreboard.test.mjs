// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("./conversion-scoreboard.mjs", import.meta.url),
);
const longBody = "\tx++;\n".repeat(201);

const FIXTURE = {
	"apps/runtime/src/a.ts": [
		'import { readFileSync } from "node:fs";',
		'import type { Stats } from "node:fs";',
		'import { execa } from "execa";',
		'import { Effect } from "effect";',
		'const isWindows = process.platform === "win32";',
		"if (isWindows) os.type();",
		'const home = process.env.HOME; process.env.SEEN = "1";',
		"// process.env.COMMENT Date.now() as any",
		'const text = "Date.now() process.platform";',
		"Date.now(); new Date(); new Date(0); setTimeout(f, 1); timers.setInterval(f);",
		"await this.prisma.thread",
		"\t.findMany();",
		"await this.prisma.$transaction(async (tx) => tx.job.create({}));",
		"// biome-ignore lint/x: why",
		"// @effect-diagnostics-next-line floatingEffect:off",
	].join("\n"),
	"apps/runtime/src/long.ts": `export function long(x: number): void {\n${longBody}}\nif (a) {\n${longBody}}\nfunction short() {\n\treturn 1;\n}\n`,
	"apps/runtime/src/host/config/env.ts": "export const a = process.env.A;\n",
	"apps/runtime/src/store/rows.ts": "await prisma.thread.count();\n",
	"apps/runtime/src/jobs.store.ts": "await db.$transaction([]);\n",
	"apps/runtime/src/generated/client.ts": "Date.now(); process.env.G;\n",
	"apps/runtime/src/a.spec.ts": [
		'vi.mock("./a");',
		'vi.mock(import("@/b"));',
		'vi.mock("express");',
		'it("one", () => {});',
		'it.each([1])("two %s", () => {});',
		"const y = z as any;",
		"/a/.test(value);",
	].join("\n"),
	"apps/runtime/src/typed.spec.ts":
		'it.each<[string, () => void]>([])("typed", () => {});\n',
	"apps/web/src/components/Own.tsx": "useThings();\n",
	"apps/runtime/src/types.ts": [
		'let d: import("node:fs").Dirent[];',
		'let m: Promise<typeof import("execa")>;',
		'await import("node:child_process");',
		'import("cross-spawn").then(run);',
	].join("\n"),
	"apps/runtime/src/b.int.spec.ts": 'test("three", () => {});\n',
	"apps/runtime/test/scenarios/s.int.spec.ts": 'it("four", () => {});\n',
	"apps/web/src/lib/api/hooks/use-things.ts":
		"export function useThings() {\n\treturn useQuery({});\n}\n",
	"apps/web/src/components/List.tsx":
		'import { Slot } from "@radix-ui/react-slot";\nimport { x } from "@ui-sdk/react";\nuseThings();\nuseMutation({});\nuseQueryClient();\n',
	"apps/web/src/components/ui/button.tsx": 'import { Slot } from "radix-ui";\n',
	"apps/web/src/components/List.test.tsx":
		'vi.mock("@/lib/api");\n// @ts-expect-error wrong on purpose\nit("five", () => {});\n',
	"apps/web/e2e/features/f.feature": "Feature: f\n  Scenario: six\n",
	"strict-folders.json": '["apps/runtime/src/host"]\n',
};

function board() {
	const repo = mkdtempSync(join(tmpdir(), "scoreboard-"));
	const git = (...args) =>
		execFileSync(
			"git",
			[
				"-c",
				"core.autocrlf=false",
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.invalid",
				...args,
			],
			{ cwd: repo, encoding: "utf8" },
		).trim();
	git("init", "-q");
	for (const [path, content] of Object.entries(FIXTURE)) {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), content);
	}
	git("add", "-A");
	const commit = git("commit-tree", git("write-tree"), "-m", "fixture");
	// The working tree differs from the ref, and the script comes in on stdin.
	writeFileSync(join(repo, "apps/runtime/src/a.ts"), "Date.now();\n");
	return JSON.parse(
		execFileSync(process.execPath, ["-", commit], {
			cwd: repo,
			input: readFileSync(script),
			encoding: "utf8",
		}),
	);
}

test("every count is exact for a fixture tree read from its ref", () => {
	const result = board();
	const counts = JSON.parse(
		JSON.stringify(result, (key, value) =>
			["commit", "date", "note", "top"].includes(key) ? undefined : value,
		),
	);
	const none = { count: 0 };
	const one = { count: 1 };
	assert.deepEqual(counts, {
		osChecksOutsideSystem: { count: 3 },
		directEnv: one,
		directTime: { count: 3 },
		directFsAndProcess: { count: 4 },
		prismaOutsideStores: { count: 1, transactionSites: { count: 2 } },
		effectFiles: { count: 1, backendFiles: 6 },
		radixImports: { insideUi: one, outsideUi: one },
		uiSdkImports: { insideUi: none, outsideUi: one },
		componentsFetchingData: { count: 2 },
		ownModuleMocks: { backend: { count: 2 }, ui: one },
		suppressions: {
			product: {
				"@ts-ignore": none,
				"@ts-expect-error": none,
				"biome-ignore": one,
				"eslint-disable": none,
				"@effect-diagnostics off": one,
				"as any": none,
			},
			tests: {
				"@ts-ignore": none,
				"@ts-expect-error": one,
				"biome-ignore": none,
				"eslint-disable": none,
				"@effect-diagnostics off": none,
				"as any": one,
			},
		},
		strictFolders: {
			file: "strict-folders.json",
			folders: ["apps/runtime/src/host"],
		},
		tests: {
			backendSmall: { files: 2, cases: 3 },
			backendIntegration: { files: 1, cases: 1 },
			scenarios: { files: 1, cases: 1 },
			uiUnit: { files: 1, cases: 1 },
			journeys: { files: 1, cases: 1 },
		},
		longFunctions: one,
	});
	assert.deepEqual(result.directTime.top, [
		{ file: "apps/runtime/src/a.ts", hits: 3 },
	]);
});

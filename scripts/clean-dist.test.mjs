// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("clean-dist.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("removes the dist of each workspace that builds, and nothing else", () => {
	const root = mkdtempSync(join(tmpdir(), "clean-dist-"));
	const put = (path, text) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	};
	const builds = JSON.stringify({ scripts: { build: "tsc" } });
	put("apps/a/package.json", builds);
	put("apps/a/dist/gone.js", "");
	put("apps/a/src/kept.ts", "");
	put("packages/b/package.json", builds);
	put("packages/b/dist/gone.js", "");
	put("packages/c/package.json", "{}");
	put("packages/c/dist/kept.js", "");

	execFileSync(process.execPath, [script, root]);

	assert.deepEqual(
		[
			"apps/a/dist",
			"apps/a/src/kept.ts",
			"packages/b/dist",
			"packages/c/dist/kept.js",
		].map((path) => existsSync(join(root, path))),
		[false, true, false, true],
	);
});

test("pnpm build cleans before it builds", () => {
	const { scripts } = JSON.parse(
		readFileSync(join(ROOT, "package.json"), "utf8"),
	);
	assert.equal(scripts.build, "node scripts/clean-dist.mjs && turbo run build");
});

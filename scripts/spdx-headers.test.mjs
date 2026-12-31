// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Every first-party source file under apps/, packages/ and tools/registry/ opens with the SPDX licence header. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = dirname(import.meta.dirname);
// Third-party sample payloads and a generated route tree.
const NOT_OURS = /__fixtures__\/|routeTree\.gen\.ts$/;

export function missingHeader(files, read) {
	return files.filter(
		(f) =>
			/^(apps|packages|tools\/registry)\/.*\.(ts|tsx|mts|mjs|cjs|js)$/.test(
				f,
			) &&
			!NOT_OURS.test(f) &&
			!read(f).slice(0, 300).includes("SPDX-License-Identifier: Apache-2.0"),
	);
}

test("a source file without the header is named", () => {
	const files = { "apps/runtime/src/a.ts": "export const a = 1;\n" };
	assert.deepEqual(
		missingHeader(Object.keys(files), (f) => files[f]),
		["apps/runtime/src/a.ts"],
	);
});

test("every first-party source file under apps/, packages/ and tools/registry/ carries the header", () => {
	const files = execFileSync("git", ["ls-files"], {
		cwd: root,
		encoding: "utf8",
	})
		.split("\n")
		.filter(Boolean);
	assert.deepEqual(
		missingHeader(files, (f) => readFileSync(join(root, f), "utf8")),
		[],
	);
});

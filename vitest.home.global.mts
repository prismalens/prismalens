// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The run root every test home lives under. Workers start after this runs, so they inherit
// PRISMALENS_TEST_ROOT and the redirected TMPDIR/TEMP/TMP; an outer harness's root is reused.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default function setup(): (() => void) | undefined {
	if (process.env.PRISMALENS_TEST_ROOT) return undefined;
	const root = mkdtempSync(join(tmpdir(), "prismalens-test-"));
	const temp = join(root, "tmp");
	mkdirSync(temp);
	const saved = {
		TMPDIR: process.env.TMPDIR,
		TEMP: process.env.TEMP,
		TMP: process.env.TMP,
	};
	process.env.PRISMALENS_TEST_ROOT = root;
	process.env.TMPDIR = temp;
	process.env.TEMP = temp;
	process.env.TMP = temp;
	return () => {
		Object.assign(process.env, saved);
		for (const [key, value] of Object.entries(saved))
			if (value === undefined) delete process.env[key];
		delete process.env.PRISMALENS_TEST_ROOT;
		rmSync(root, { recursive: true, force: true, maxRetries: 10 });
	};
}

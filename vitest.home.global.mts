// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The run root every test home lives under. Workers start after this runs, so they inherit
// PRISMALENS_TEST_ROOT and the redirected TMPDIR/TEMP/TMP; an outer harness's root is reused.
import { createRunRoot } from "./scripts/lib/run-root.mjs";

export default function setup(): (() => void) | undefined {
	if (process.env.PRISMALENS_TEST_ROOT) return undefined;
	const run = createRunRoot();
	const saved = {
		TMPDIR: process.env.TMPDIR,
		TEMP: process.env.TEMP,
		TMP: process.env.TMP,
	};
	Object.assign(process.env, run.env);
	return () => {
		Object.assign(process.env, saved);
		for (const [key, value] of Object.entries(saved))
			if (value === undefined) delete process.env[key];
		delete process.env.PRISMALENS_TEST_ROOT;
		run.remove();
	};
}

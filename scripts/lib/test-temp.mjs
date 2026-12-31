// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The first import of every test file under scripts/: the file's OS temp becomes one run root,
// removed when the file ends, also when it is run on its own. An outer run's root is reused.
import { holdRunRoot, ownRunRoot } from "./run-root.mjs";

if (process.env.PRISMALENS_TEST_ROOT)
	holdRunRoot(process.env.PRISMALENS_TEST_ROOT);
else {
	const run = ownRunRoot((root, error) => {
		console.error(`left behind: ${root} (${error.message})`);
		process.exitCode = 1;
	});
	Object.assign(process.env, run.env);
}

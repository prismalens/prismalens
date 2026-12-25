// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The first import of every test file under scripts/: the file's OS temp becomes one run root,
// removed when the file ends, also when it is run on its own. An outer run's root is reused.
import { createRunRoot } from "./run-root.mjs";

if (!process.env.PRISMALENS_TEST_ROOT) {
	const run = createRunRoot();
	Object.assign(process.env, run.env);
	process.on("exit", () => {
		try {
			run.remove();
		} catch (error) {
			console.error(`left behind: ${run.root} (${error.message})`);
			process.exitCode = 1;
		}
	});
}

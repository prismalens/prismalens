// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const dir = import.meta.dirname;

// Only `acp` starts a probe process: it is recorded, then held at the gate while a `gate` file exists.
// Status commands such as `auth list` would otherwise run the ACP server and hang, so they exit.
if (process.argv.includes("--version")) {
	// the version probe prints and ends on its own
} else if (!process.argv.includes("acp")) {
	process.exit(0);
} else {
	appendFileSync(join(dir, "spawns.log"), `${process.pid}\n`);
	for (
		let i = 0;
		i < 800 &&
		existsSync(join(dir, "gate")) &&
		!existsSync(join(dir, "release")) &&
		!existsSync(join(dir, `release-${process.pid}`));
		i++
	)
		await sleep(25);
}

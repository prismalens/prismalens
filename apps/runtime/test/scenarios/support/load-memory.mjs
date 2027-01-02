// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Preload for the built API under load: keeps the process's peak resident set in LOAD_MEMORY_FILE. */
import { writeFileSync } from "node:fs";

const file = process.env.LOAD_MEMORY_FILE;
// The agents the API starts inherit its environment, not its `--import`, so only it writes.
if (file)
	setInterval(() => {
		// maxRSS is in kilobytes on every platform.
		writeFileSync(file, String(process.resourceUsage().maxRSS));
	}, 500).unref();

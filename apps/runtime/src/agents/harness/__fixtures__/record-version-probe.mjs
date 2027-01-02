// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, writeFileSync } from "node:fs";
import { watch } from "node:fs/promises";
import { join } from "node:path";

const dir = import.meta.dirname;

if (process.argv.includes("--version")) {
	const names = [
		"OPENCODE_AUTH_CONTENT",
		"ANTHROPIC_API_KEY",
		"PRISMALENS_X",
		"XDG_DATA_HOME",
		"GROQ_API_KEY",
	];
	const values = new Map(
		Object.entries(process.env).map(([name, value]) => [
			name.toUpperCase(),
			value,
		]),
	);
	const env = Object.fromEntries(names.map((name) => [name, values.get(name)]));
	const version = process.argv[process.argv.indexOf("--cli-version") + 1];
	const record = () =>
		writeFileSync(
			join(dir, "version-probe.json"),
			JSON.stringify({ version, env }),
		);

	if (existsSync(join(dir, "pause-version"))) {
		const waitForRelease = async () => {
			for await (const _event of watch(dir, {
				signal: AbortSignal.timeout(5_000),
			})) {
				if (existsSync(join(dir, "release-version"))) return;
			}
		};
		// Subscribe before announcing the probe so a fast settings write cannot race the watcher.
		const released = waitForRelease();
		record();
		await released;
	} else {
		record();
	}
} else if (existsSync(join(dir, "pause-session"))) {
	writeFileSync(join(dir, "session-held"), "");
	while (!existsSync(join(dir, "release-session")))
		await new Promise((resolve) => setTimeout(resolve, 50));
}

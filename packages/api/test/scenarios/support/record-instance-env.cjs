// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const { appendFileSync } = require("node:fs");
const { join } = require("node:path");

if (!process.argv.includes("--version")) {
	const names = [
		"CLAUDE_CONFIG_DIR",
		"ANTHROPIC_CONFIG_DIR",
		"ANTHROPIC_API_KEY",
		"anthropic_base_url",
		"CLAUDE_CODE_OAUTH_TOKEN",
	];
	const env = Object.fromEntries(
		names.map((name) => [name, process.env[name]]),
	);
	appendFileSync(
		join(__dirname, "instance-env.jsonl"),
		JSON.stringify(env) + "\n",
	);
}

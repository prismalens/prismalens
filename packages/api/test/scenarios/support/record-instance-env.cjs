// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const { appendFileSync } = require("node:fs");
const { join } = require("node:path");

if (!process.argv.includes("--version")) {
	const names = process.argv.includes("opencode")
		? [
				"OPENCODE_AUTH_CONTENT",
				"OPENCODE_DB",
				"ANTHROPIC_API_KEY",
				"OPENAI_API_KEY",
				"GEMINI_API_KEY",
				"GOOGLE_GENERATIVE_AI_API_KEY",
				"GOOGLE_API_KEY",
				"OPENROUTER_API_KEY",
				"XDG_DATA_HOME",
				"OPENCODE_CONFIG_DIR",
				"XDG_CONFIG_HOME",
				"GROQ_API_KEY",
			]
		: [
				"CLAUDE_CONFIG_DIR",
				"ANTHROPIC_CONFIG_DIR",
				"ANTHROPIC_API_KEY",
				"anthropic_base_url",
				"CLAUDE_CODE_OAUTH_TOKEN",
			];
	const values = new Map(
		Object.entries(process.env).map(([key, value]) => [
			key.toUpperCase(),
			value,
		]),
	);
	const env = Object.fromEntries(
		names.map((name) => [name, values.get(name.toUpperCase())]),
	);
	appendFileSync(
		join(__dirname, "instance-env.jsonl"),
		JSON.stringify(env) + "\n",
	);
}

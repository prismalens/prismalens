// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineCommand } from "./command.js";
import { assertKnownFlags } from "./flags.js";
import { HOME_FLAG } from "./home-flag.js";

export async function reportOrphans(mode: "manual" | "inspect") {
	const { cleanFromCli } = await import("@prismalens/api/clean");
	const { bytes, skipped, secretFiles } = await cleanFromCli(mode);
	if (mode === "manual")
		for (const path of secretFiles)
			console.log(`Temporary secret file: ${path}`);
	const discard =
		process.platform === "win32"
			? "To discard it, run in PowerShell:"
			: "To discard it:";
	for (const { path, command } of skipped)
		console.log(
			`Kept ${path} with local changes or unpushed commits. ${discard} ${command}`,
		);
	return bytes;
}

export default defineCommand({
	feature: "worktrees",
	meta: {
		name: "clean",
		description:
			"Clear caches, old temporary files and excess backups without prompting.",
	},
	args: { home: HOME_FLAG },
	async run({ args, cmd }) {
		assertKnownFlags(args, cmd);
		const bytes = await reportOrphans("manual");
		console.log(`Freed ${bytes} bytes.`);
	},
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Every prompt the agent itself got since `since`; the thread namer's own are not turns. */
export function promptsSince(since: number): string[] {
	const log = join(
		process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "",
		"fake-agent-state",
		"prompts.jsonl",
	);
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { at: number; prompt: { text?: string }[] })
		.filter((l) => l.at >= since)
		.map((l) => l.prompt.map((b) => b.text ?? "").join(""))
		.filter((t) => !t.startsWith("You name threads."));
}

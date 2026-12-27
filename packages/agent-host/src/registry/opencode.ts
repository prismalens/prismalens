// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel, SessionRule } from "./levels.js";

const RESTRICTED = [
	"bash",
	"edit",
	"webfetch",
	"websearch",
	"codesearch",
	"external_directory",
	"doom_loop",
] as const;
const ALWAYS_ALLOWED = [
	"question",
	"read",
	"glob",
	"grep",
	"lsp",
	"todowrite",
	"task",
	"skill",
] as const;

const rule = (
	permission: string,
	action: SessionRule["action"],
	pattern = "*",
): SessionRule => ({ permission, pattern, action });

/**
 * The session's rules for a level. OpenCode checks them after every config file's, so the level
 * decides what runs. Denies come first: a sub-agent session starts with only its parent's denies.
 */
export function opencodeSessionRules(
	level: AccessLevel,
	run: { gateway?: string },
): SessionRule[] {
	if (level === "full-access")
		return [rule("*", "allow"), rule("external_directory", "allow")];
	const rules = [
		rule("*", "deny"),
		...RESTRICTED.map((p) => rule(p, "deny")),
		rule("*", "ask"),
		...RESTRICTED.map((p) => rule(p, "ask")),
		...ALWAYS_ALLOWED.map((p) => rule(p, "allow")),
		rule("read", "ask", "*.env"),
		rule("read", "ask", "*.env.*"),
		rule("read", "allow", "*.env.example"),
	];
	if (level === "auto-edits") rules.push(rule("edit", "allow"));
	// OpenCode names an MCP tool "<server>_<tool>", the server's name sanitized like this.
	if (run.gateway)
		rules.push(
			rule(`${run.gateway.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`, "allow"),
		);
	return rules;
}

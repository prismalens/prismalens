// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel, JsonObject, SessionRule } from "./levels.js";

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

/** OpenCode's name for a server's tools: "<server>_<tool>", the server's name sanitized like this. */
const toolsOf = (server: string) =>
	`${server.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`;

/** The 2.x policy that makes a tool ask every time, whatever its permission rules say. */
export const OPENCODE_AUTO = "experimental.tool.auto";

/**
 * 2.x takes no rules per session, so below Full access every tool asks and PrismaLens answers for
 * the level. The four that only talk or start asking sub-agents run, as on 1.x; reads ask, for credential files.
 */
export function opencodePolicies(run: { gateway?: string }): JsonObject[] {
	const auto = (resource: string, effect: "allow" | "deny") => ({
		action: OPENCODE_AUTO,
		resource,
		effect,
	});
	return [
		auto("*", "deny"),
		...["question", "todowrite", "subagent", "skill"].map((tool) =>
			auto(`${tool}:*`, "allow"),
		),
		...(run.gateway ? [auto(toolsOf(run.gateway), "allow")] : []),
		{ action: "experimental.permission.save", resource: "*", effect: "deny" },
	];
}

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
	if (run.gateway) rules.push(rule(toolsOf(run.gateway), "allow"));
	return rules;
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fileVerb } from "@prismalens/contracts";
import { sourceLabel } from "./source-label";

/** How a run's commands and paths read in the transcript and run details. */

/** The agent's own words, without the engine's "harness exited early (…):" wrapper. */
export function harnessWords(error: string): string {
	return error.replace(/^harness exited early \([^)]*\):\s*/i, "").trim();
}

/** A path inside the run's copy reads as `repo/…`, never the run's workspace path (walk f16). */
export function shortPath(text: string, cwd: string | null | undefined) {
	if (!cwd) return text;
	const base = cwd.replace(/[/\\]+$/, "");
	return text.split(`${base}/`).join("repo/").split(base).join("repo");
}

/** One step a script only sets up with: `cd x`, `A=1`, `. env.sh`, `export A=1`, `set -e`. */
const SETUP =
	/^\s*(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)|(?:export\s+)?\w+=(?:"[^"]*"|'[^']*'|[^\s;&()`$]*)|(?:\.|source)\s+[^\s;&]+|set\s+-\w+(?:\s+pipefail)?)\s*(?:&&|;|\n)\s*/;

/** The part of a command that says what it does, past the setup it opens with. */
export function commandGist(command: string): string {
	let rest = command;
	for (let next = rest.replace(SETUP, ""); next !== rest; ) {
		rest = next;
		next = rest.replace(SETUP, "");
	}
	// A script fed on the line names its runner, not its body.
	const line = (rest.trim() || command).split("\n")[0] ?? "";
	const fed = line.search(/(?<=\s|\s-)<<-?\s*['"]?\w/);
	if (fed < 0) return line;
	return `${line.slice(0, fed).trimEnd().replace(/\s-$/, "").trimEnd()} script`;
}

/** `ctx_batch_execute` and `context-mode` from `mcp__plugin_context-mode_context-mode__ctx_batch_execute`. */
export function mcpTool(name: string): { tool: string; server: string } | null {
	const m = /^mcp__(.+?)__(.+)$/.exec(name.trim());
	if (!m?.[1] || !m[2]) return null;
	// A plugin's server reads `plugin_<plugin>_<server>`; the server is what a person named.
	const server = m[1].replace(/^plugin_(.+)_\1$/, "$1").replace(/^plugin_/, "");
	return { tool: m[2], server };
}

/**
 * What ran, as a command or a path, from the engine's `name(args)` source
 * (acp-adapter.ts deriveSource): `git show e87ad72`, `read api/books.py`.
 */
export function commandText(source: string, cwd?: string | null): string {
	const { name: raw, args } = splitSource(source.trim());
	const name = raw.replace(/^`([\s\S]*)`$/, "$1").trim();
	const mcp = mcpTool(name);
	if (mcp) return `${mcp.tool} (${mcp.server})`;
	if (args) {
		const command = args.command ?? args.cmd;
		if (typeof command === "string" && command.trim())
			return shortPath(command.trim(), cwd);
		const path = args.path ?? args.filePath ?? args.file_path;
		if (typeof path === "string") {
			const verb =
				fileVerb(name) !== "read"
					? fileVerb(name)
					: "new_string" in args || "old_string" in args
						? "edit"
						: "content" in args
							? "write"
							: "read";
			return `${verb} ${shortPath(path, cwd)}`;
		}
	}
	const word = sourceLabel(name);
	return word === name ? shortPath(name, cwd) : word;
}

/** `name(args)` split where the rest parses as the args object; a name may span lines (#673 w8-11). */
function splitSource(source: string): {
	name: string;
	args: Record<string, unknown> | null;
} {
	if (source.endsWith("})"))
		for (const m of Array.from(source.matchAll(/\(\{/g))) {
			const at = m.index ?? 0;
			try {
				const args: unknown = JSON.parse(source.slice(at + 1, -1));
				if (args && typeof args === "object" && !Array.isArray(args))
					return {
						name: source.slice(0, at),
						args: args as Record<string, unknown>,
					};
			} catch {
				// Not the args yet: a `({` inside the command itself.
			}
		}
	return { name: source, args: null };
}

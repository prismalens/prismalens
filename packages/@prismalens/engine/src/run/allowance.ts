// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What "Always allow" on one ask would cover, in PrismaLens's own rules, so every agent
 * offers the same and Settings can list it and take it back. A later call is allowed only
 * when its own allowance is the very same one, so a rule is never matched by a pattern.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { AskAllowance } from "@prismalens/contracts";
import { parse } from "shell-quote";
import { namesCredential } from "./auto-review.js";
import type { PermissionRequest } from "./permission.js";

type Call = NonNullable<PermissionRequest["toolCall"]>;

const SHELLS =
	/^(?:.*[\\/])?(?:ba|z|da)?sh(?:\.exe)?$|^(?:.*[\\/])?(?:powershell|pwsh)(?:\.exe)?$/i;
const SHELL_FLAG = /^-(?:l?c|Command)$/i;

const rawOf = (call: Call): Record<string, unknown> =>
	call.rawInput && typeof call.rawInput === "object"
		? (call.rawInput as Record<string, unknown>)
		: {};

/** The command as one line of shell, without the shell an agent wraps it in; null when the call names none. */
export function commandLineOf(call: Call | undefined): string | null {
	const raw = call ? rawOf(call) : {};
	const command = raw.command ?? raw.cmd;
	if (typeof command === "string") return command.trim() || null;
	if (
		!Array.isArray(command) ||
		!command.length ||
		!command.every((w): w is string => typeof w === "string")
	)
		return null;
	const [shell = "", flag = "", line, ...rest] = command;
	if (SHELLS.test(shell) && SHELL_FLAG.test(flag) && line && !rest.length)
		return line.trim() || null;
	return command.join(" ");
}

/** The folder a call runs in: the one it names, else the session's. */
export function folderOfCall(call: Call | undefined, cwd: string): string {
	const raw = call ? rawOf(call) : {};
	const named = raw.workdir ?? raw.cwd;
	return typeof named === "string" && named ? path.resolve(cwd, named) : cwd;
}

/** The agent's own account of the call, when it gave one beside the command. */
export function saidOfCall(call: Call | undefined): string | null {
	const raw = call ? rawOf(call) : {};
	for (const v of [raw.description, raw.justification, raw.reason]) {
		const text = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
		if (text && text !== commandLineOf(call)) return text.slice(0, 500);
	}
	return null;
}

/**
 * The words of each step of a line that only joins plain commands with `&&`; null for a line
 * with anything a shell expands, pipes, redirects or runs beside them.
 */
export function plainSteps(line: string): string[][] | null {
	if (/[\0\r\n`$]/.test(line)) return null;
	const steps: string[][] = [[]];
	for (const token of parse(line)) {
		if (typeof token === "string") {
			// cmd.exe does not read a single quote as one, so it may act on what it holds.
			if (/[&|<>;]/.test(token)) return null;
			steps.at(-1)?.push(token);
		} else if ("pattern" in token) steps.at(-1)?.push(token.pattern);
		else if ("op" in token && token.op === "&&") steps.push([]);
		else return null;
	}
	return steps.every((s) => s.length > 0) ? steps : null;
}

const HELD = "\uE000";
/** The text a quoted here-document puts in one word: `"$(cat <<'EOF' … EOF)"`, which no shell expands. */
const HEREDOC =
	/^"\$\(cat <<-?\s*(['"])(\w+)\1\r?\n([\s\S]*?)\r?\n[ \t]*\2\r?\n?[ \t]*\)"/;

/** PowerShell's own quote over many lines: `@'…'@`. */
const HERE_STRING = /^@(?:'\r?\n([\s\S]*?)\r?\n'|"\r?\n([^$`]*?)\r?\n")@/;
/** Where a step's output goes when that is nowhere, or on to be shown: the step itself is the same. */
const UNSEEN =
	/\s+(?:2>&1|[12&]?>\s*(?:\/dev\/null|\$null|NUL))(?=\s|$)|\s*\|\s*(?:cat|head|tail|Out-String|Out-Host|Select-Object)(?:\s+-{1,2}[\w=-]+(?:\s+\d+)?)*\s*$/gi;
/** Settings before a program that change how it signs in or prints, never what it does or where. */
const QUIET_SETTING =
	/^(?:GIT_(?:AUTHOR|COMMITTER)_\w+|GIT_(?:TERMINAL_PROMPT|PAGER)|GH_(?:PAGER|TOKEN|PROMPT_DISABLED)|GITHUB_TOKEN|NO_COLOR|PAGER|CI|LANG|LC_ALL)=/;

/**
 * {@link plainSteps} of a line whose double-quoted words may hold lines and marks a shell takes
 * as they stand, such as a commit's whole message. For saying what a call does, never for
 * letting it run.
 */
export function saidSteps(line: string): string[][] | null {
	if (line.includes(HELD) || line.includes("\0")) return null;
	const held: string[] = [];
	const hold = (text: string) => `"${HELD}${held.push(text) - 1}${HELD}"`;
	let rest = line;
	let plain = "";
	while (rest) {
		const here = HEREDOC.exec(rest);
		const string = HERE_STRING.exec(rest);
		const quoted = /^'[^']*'|^"((?:[^"\\]|\\[\s\S])*)"/.exec(rest);
		const [taken] = here ?? string ?? quoted ?? rest;
		if (here) plain += hold(here[3] ?? "");
		else if (string) plain += hold(string[1] ?? string[2] ?? "");
		else if (quoted?.[1] !== undefined && !/[$`\\]/.test(quoted[1]))
			plain += hold(quoted[1]);
		// cmd.exe, which reads no single quote, takes one line only.
		else if (quoted && taken?.startsWith("'") && taken.includes("\n"))
			plain += hold(taken.slice(1, -1));
		else plain += taken;
		rest = rest.slice(taken?.length || 1);
	}
	const steps = plainSteps(plain.replace(UNSEEN, ""));
	return (
		steps?.map((step) => {
			const from = step.findIndex((word) => !QUIET_SETTING.test(word));
			const [program = "", ...args] = step.slice(Math.max(from, 0));
			return [program.replace(/\.exe$/i, ""), ...args].map((word) =>
				word.replace(/\uE000(\d+)\uE000/g, (_, i) => held[Number(i)] ?? ""),
			);
		}) ?? null
	);
}

const words = (s: string) => new Set(s.split(" "));
const CHECKS =
	"test lint build typecheck check format fmt vet clippy tsc coverage";
/** Verbs whose every use is covered by one yes: they read, or check and build the project. */
const VERBS: Record<string, ReadonlySet<string>> = {
	git: words("status diff log show blame ls-files rev-parse add"),
	npm: words(CHECKS),
	pnpm: words(CHECKS),
	yarn: words(CHECKS),
	bun: words(CHECKS),
	cargo: words(CHECKS),
	go: words(CHECKS),
	dotnet: words(CHECKS),
	docker: words("ps images logs"),
};
const RUNS_SCRIPTS = words("npm pnpm yarn bun");
const RUNS_TARGETS = words("make just gradle ./gradlew mvn");
const RUNS_TOOLS = words("npx bunx");
const TOOLS = words(
	"vitest jest playwright pytest tsc eslint biome prettier ruff mypy oxlint rspec phpunit",
);
const READERS = words(
	"ls dir cat head tail grep rg wc pwd which tree stat du Get-ChildItem Get-Content Select-String Test-Path Get-Location",
);
const GH_READS: Record<string, ReadonlySet<string>> = {
	pr: words("view list diff checks status"),
	issue: words("view list status"),
	run: words("view list"),
	repo: words("view list"),
};
const PLAIN = /^[\w.:@/-]+$/;

/** The leading words that name the whole kind of command; null when only the exact command is safe to keep. */
function commandPrefix(step: readonly string[]): string | null {
	const [program = "", verb = "", third = ""] = step;
	const two = PLAIN.test(verb) && !verb.startsWith("-");
	const three = two && PLAIN.test(third) && !third.startsWith("-");
	if (READERS.has(program) || TOOLS.has(program)) return program;
	if (RUNS_SCRIPTS.has(program) && verb === "run" && three)
		return `${program} run ${third}`;
	if (two && VERBS[program]?.has(verb)) return `${program} ${verb}`;
	if (two && RUNS_TARGETS.has(program)) return `${program} ${verb}`;
	if (RUNS_TOOLS.has(program) && TOOLS.has(verb)) return `${program} ${verb}`;
	if (program === "gh" && three && GH_READS[verb]?.has(third))
		return `gh ${verb} ${third}`;
	return null;
}

const inside = (cwd: string, target: string): string | null => {
	const rel = path.relative(cwd, path.resolve(cwd, target));
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
		? null
		: rel.split(path.sep).join("/");
};

/** An argument that points out of the folder, or at a file that may hold keys, is never part of a broad yes. */
const strays = (step: readonly string[], cwd: string): boolean =>
	step
		.slice(1)
		.flatMap((w) => [w, w.slice(w.indexOf("=") + 1)])
		.some(
			(w) =>
				/^~|^%|^[a-z][a-z0-9+.-]*:\/\//i.test(w) ||
				(/[\\/]|^\.\.$/.test(w) && inside(cwd, w) === null) ||
				namesCredential({ rawInput: { path: w } }),
		);

/** Input that says how the call is told or timed, not what it does. */
const SAID = words(
	"command cmd description title explanation justification reason timeout timeout_ms yield_time_ms max_output_tokens run_in_background is_background cwd workdir",
);

const hash = (v: unknown) =>
	createHash("sha256").update(JSON.stringify(v)).digest("hex");

const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s);

const FILE_KEYS = ["file_path", "filePath", "path", "abs_path"] as const;

export function allowanceOf(
	call: Call | undefined,
	cwd: string,
): AskAllowance | null {
	if (!call) return null;
	const raw = rawOf(call);
	const kind = call.kind ?? null;
	const line = commandLineOf(call);
	if (kind === "execute" || line) {
		if (!line) return null;
		const dir = inside(cwd, folderOfCall(call, cwd));
		// Anything else the call asks for, such as running outside a sandbox, belongs to the exact action.
		const more = Object.entries(raw)
			.filter(([k, v]) => !SAID.has(k) && v != null && v !== false)
			.sort(([a], [b]) => (a < b ? -1 : 1));
		// PowerShell and cmd read a backslash as a separator, where the shell reader drops it.
		const steps = plainSteps(line.replaceAll("\\", "/"));
		const step = steps?.length === 1 ? steps[0] : undefined;
		const prefix =
			step && dir !== null && !more.length && !strays(step, cwd)
				? commandPrefix(step)
				: null;
		return prefix
			? { kind: "command", rule: prefix, label: prefix }
			: {
					kind: "exact",
					rule: hash([line, dir ?? folderOfCall(call, cwd), more]),
					label: clip(line),
				};
	}
	if (kind === "edit") {
		const named = [
			...FILE_KEYS.map((k) => raw[k]),
			...(call.locations ?? []).map((l) => l.path),
		].filter((p): p is string => typeof p === "string" && p !== "");
		const files = new Set(named.map((p) => inside(cwd, p)));
		const [file] = files;
		if (
			files.size !== 1 ||
			!file ||
			/(^|\/)\.git(\/|$)/.test(file) ||
			namesCredential(call)
		)
			return null;
		return { kind: "file", rule: file, label: clip(file) };
	}
	if (kind === "fetch" && typeof raw.url === "string") {
		if (!URL.canParse(raw.url)) return null;
		const url = new URL(raw.url);
		return /^https?:$/.test(url.protocol) && !url.username
			? { kind: "site", rule: url.host, label: url.host }
			: null;
	}
	if (kind && !["other", "fetch", "search"].includes(kind)) return null;
	// Agents title a tool's call with its name alone; a title with anything more may carry the call's own words.
	const tool = /^[\w-]+(?:[_.][\w-]+)*$/.exec(call.title?.trim() ?? "")?.[0];
	if (!tool || tool.length > 200) return null;
	const short = /^mcp(?:__|\.)[\w-]+?(?:__|\.)(.+)$/.exec(tool)?.[1] ?? tool;
	return { kind: "tool", rule: tool, label: clip(short) };
}

/** What stands always allowed: `id` names it where a person can take it back. */
export type Standing = Pick<AskAllowance, "kind" | "rule"> & { id?: string };

/** The standing allowance a person gave this call, if any. */
export function standingFor(
	call: Call | undefined,
	cwd: string,
	allowed: readonly Standing[],
): Standing | undefined {
	if (!allowed.length) return undefined;
	const own = allowanceOf(call, cwd);
	return own
		? allowed.find((a) => a.kind === own.kind && a.rule === own.rule)
		: undefined;
}

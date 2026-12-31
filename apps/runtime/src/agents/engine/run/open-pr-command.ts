// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads a shell line that does one thing: `gh pr create` for the checkout it runs in, after at most
 * one `cd`. Anything it does not fully understand is null, and the person is asked.
 */

/** The folder a line goes to first, and the files the command reads. */
export interface OpensPr {
	cd: string | null;
	files: string[];
}

const VALUE_FLAGS = new Map([
	["-t", "text"],
	["--title", "text"],
	["-b", "text"],
	["--body", "text"],
	["-B", "branch"],
	["--base", "branch"],
	["-H", "branch"],
	["--head", "branch"],
	["-l", "text"],
	["--label", "text"],
	["-a", "text"],
	["--assignee", "text"],
	["-r", "text"],
	["--reviewer", "text"],
	["-m", "text"],
	["--milestone", "text"],
	["-F", "file"],
	["--body-file", "file"],
	["-T", "file"],
	["--template", "file"],
] as const);

/** Not --repo, which opens it elsewhere, nor --web, --editor and --recover, which leave this command. */
const FLAGS = new Set([
	"-d",
	"--draft",
	"-f",
	"--fill",
	"--fill-first",
	"--fill-verbose",
	"--no-maintainer-edit",
	"--dry-run",
]);

/** No `owner:branch`: that names another repository's branch. */
const BRANCH = /^[A-Za-z0-9_][\w./+-]*$/;

/** What `gh pr create` with these words reads, or null when they ask for more than opening it. */
export function prCreateFiles(words: readonly string[]): string[] | null {
	const [gh, pr, create, ...args] = words;
	if (gh !== "gh" || pr !== "pr" || (create !== "create" && create !== "new"))
		return null;
	const files: string[] = [];
	let explicitHead = false;
	for (let i = 0; i < args.length; i++) {
		const word = args[i] ?? "";
		if (FLAGS.has(word)) continue;
		const eq = word.startsWith("--") ? word.indexOf("=") : -1;
		const flag = eq > 0 ? word.slice(0, eq) : word;
		const kind = VALUE_FLAGS.get(flag as "--title");
		const value = eq > 0 ? word.slice(eq + 1) : args[++i];
		if (!kind || value === undefined) return null;
		if (kind === "branch" && !BRANCH.test(value)) return null;
		if (flag === "--head" || flag === "-H") explicitHead = true;
		if (kind === "file") {
			if (value === "" || value.startsWith("-")) return null;
			files.push(value);
		}
	}
	// Without --head, gh may push or fork (https://cli.github.com/manual/gh_pr_create).
	return explicitHead ? files : null;
}

/** Reads one shell line. `win`: PowerShell or cmd may run it, so it must mean the same there. */
export function readOpenPr(line: string, win: boolean): OpensPr | null {
	const words = wordsOf(line.trim(), win);
	if (!words) return null;
	const [first, cd, and] = words;
	const goes = first === "cd" && and === JOIN;
	const rest = goes ? words.slice(3) : words;
	if (rest.some((w) => typeof w !== "string")) return null;
	if (goes && (typeof cd !== "string" || cd === "" || cd.startsWith("-")))
		return null;
	const files = prCreateFiles(rest as string[]);
	return files && { cd: goes ? (cd as string) : null, files };
}

/** The `&&` between two steps, which no quoted word can be taken for. */
const JOIN = Symbol("&&");

const PLAIN = /[\w./:@=,+#-]/;
/** A quoted here-document as `"$(cat <<'EOF' … EOF)"`: its text is never expanded. */
const HEREDOC = /^\$\(cat <<'(\w+)'\n/;

function wordsOf(line: string, win: boolean): (string | typeof JOIN)[] | null {
	const words: (string | typeof JOIN)[] = [];
	let word: string | null = null;
	for (let i = 0; i < line.length; ) {
		const c = line[i] as string;
		const rest = line.slice(i);
		if (c === " " || c === "\t") {
			if (word !== null) words.push(word);
			word = null;
			i++;
			continue;
		}
		if (word === null && rest.startsWith("&& ")) {
			words.push(JOIN);
			i += 2;
			continue;
		}
		if (word === null && rest === "2>&1") return words;
		const quoted =
			c === '"' ? inDouble(rest, win) : c === "'" ? inSingle(rest, win) : null;
		if (quoted) {
			word = (word ?? "") + quoted.text;
			i += quoted.length;
			continue;
		}
		if (!PLAIN.test(c)) return null;
		word = (word ?? "") + c;
		i++;
	}
	if (word !== null) words.push(word);
	return words;
}

interface Quoted {
	text: string;
	/** With its quotes. */
	length: number;
}

function inSingle(from: string, win: boolean): Quoted | null {
	const end = from.indexOf("'", 1);
	if (end < 0) return null;
	const text = from.slice(1, end);
	// cmd reads no single quotes: it would act on these, or take what follows a space as a flag.
	if (win && /[&|<>()"%^]|[ \t]-/.test(text)) return null;
	return { text, length: end + 1 };
}

function inDouble(from: string, win: boolean): Quoted | null {
	const doc = HEREDOC.exec(from.slice(1));
	if (doc) {
		const body = 1 + doc[0].length;
		const closes = `\n${doc[1]}\n`;
		// From the line break that opened it: the text itself may be empty.
		const at = from.indexOf(closes, body - 1);
		const after =
			at < 0 ? null : /^\s*\)"/.exec(from.slice(at + closes.length));
		return after
			? {
					text: from.slice(body, Math.max(body, at)),
					length: at + closes.length + after[0].length,
				}
			: null;
	}
	let text = "";
	for (let i = 1; i < from.length; i++) {
		const c = from[i] as string;
		if (c === '"') return { text, length: i + 1 };
		if (c === "$" || c === "`" || c === "!") return null;
		if (win && c === "%") return null;
		if (c === "\\") {
			const next = from[i + 1];
			// PowerShell and cmd end the text at `\"`, where bash goes on.
			if (next === '"' && win) return null;
			if (next === '"' || next === "\\") {
				text += next;
				i++;
				continue;
			}
		}
		text += c;
	}
	return null;
}

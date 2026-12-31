// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PrismaLens's own reviewer for Auto, on an agent with none of its own: it passes file
 * changes inside the thread's folder, read-only commands, and the project's test, build
 * and lint scripts. Whatever it does not fully understand goes to the person.
 */
import path from "node:path";
import { parse } from "shell-quote";
import { type OpensPr, prCreateFiles, readOpenPr } from "./open-pr-command.js";
import { plainPathText } from "./written-path.js";

/** The folder a thread works in, and what the reviewer reads of the disk there. */
export interface ThreadFolder {
	/** The folders a change may land in. */
	roots: readonly string[];
	/** Where the agent's shell starts. */
	cwd: string;
	platform: NodeJS.Platform;
	/** Symlinks resolved; the path itself when nothing is there, null for a broken link or an unreadable path. */
	real(p: string): string | null;
	/** The script names of the `package.json` in `dir`; null when it has none. */
	scripts(dir: string): readonly string[] | null;
	/** Folders in the thread's own repositories. */
	repos: readonly string[];
	/** The top of the repository git finds from `dir`; null when there is none. */
	repoOf(dir: string): string | null;
}

/** What an agent asks to do, as ACP's tool call carries it. */
export interface ReviewedAction {
	title?: string;
	kind?: string;
	rawInput?: unknown;
	locations?: { path?: string }[];
	/** What ACP shows of the change; a diff names its file. */
	content?: { path?: string }[];
}

type Folder = ThreadFolder & { p: typeof path.posix; win: boolean };

const FILE_CHANGES = new Set(["edit", "delete", "move"]);

/** True when the rules allow the action; false sends it to the person. */
export function reviewedByRules(
	action: ReviewedAction,
	folder: ThreadFolder,
): boolean {
	const f = folderOf(folder);
	const raw = rawOf(action);
	// A command decides first, whatever kind the agent gave the call.
	if (action.kind === "execute" || raw.command !== undefined)
		return (
			!!shownPaths(action)?.every((w) => inside(w, f.cwd, f)) &&
			commandAllowed(raw, f)
		);
	return (
		!!action.kind &&
		FILE_CHANGES.has(action.kind) &&
		fileChangeAllowed(action, raw, f)
	);
}

/**
 * True for a command that only opens a pull request for one of the thread's own checkouts, reading no
 * file outside the thread's folder. Auto runs it whoever reviews; a push is still asked about.
 */
export function opensPullRequest(
	action: ReviewedAction,
	folder: ThreadFolder,
): boolean {
	const f = folderOf(folder);
	const at = commandAt(rawOf(action), f);
	const pr = at && openPrIn(at.command, f);
	if (!pr || !shownPaths(action)?.every((w) => inside(w, f.cwd, f)))
		return false;
	if (pr.cd !== null && !pathArg(pr.cd, at.cwd, f)) return false;
	const from = pr.cd === null ? at.cwd : f.p.resolve(at.cwd, pr.cd);
	if (!inOwnRepo(pr.cd ?? ".", at.cwd, f)) return false;
	return pr.files.every((w) => pathArg(w, from, f));
}

/** A submodule or a clone inside the thread's folder is another repository, so its pull request is asked about. */
function inOwnRepo(word: string, from: string, f: Folder): boolean {
	const repoAt = (p: string | null) => {
		const at = p === null ? null : f.real(p);
		return at === null ? null : f.repoOf(at);
	};
	const own = f.repos.map(repoAt).filter((top) => top !== null);
	return [f.p.resolve(from, word), physical(word, from, f)].every((p) => {
		const top = repoAt(p);
		return top !== null && own.includes(top);
	});
}

const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh$/;

function openPrIn(command: unknown, f: Folder): OpensPr | null {
	if (typeof command === "string") return readOpenPr(command, f.win);
	if (!isWords(command)) return null;
	const [shell = "", flag = "", line, ...more] = command;
	if (SHELL.test(shell) && /^-l?c$/.test(flag) && line && !more.length)
		return readOpenPr(line, false);
	if (joinsAsLine(command, f)) return null;
	const files = prCreateFiles(command);
	return files && { cd: null, files };
}

/** True for an edit, delete or move whose every named path, both ends of a move, stays in the folder. */
export function fileChangeInside(
	action: ReviewedAction,
	folder: ThreadFolder,
): boolean {
	return (
		!!action.kind &&
		FILE_CHANGES.has(action.kind) &&
		fileChangeAllowed(action, rawOf(action), folderOf(folder))
	);
}

/** True when a path the action names is a credential file, or its paths cannot be read. */
export function namesCredential(action: ReviewedAction): boolean {
	const named = pathsIn(rawOf(action), "");
	const shown = shownPaths(action);
	if (!named || !shown) return true;
	return [...named, ...shown].some((w) =>
		CREDENTIALS.test(w.split(/[\\/]/).at(-1) ?? ""),
	);
}

const folderOf = (folder: ThreadFolder): Folder => {
	const win = folder.platform === "win32";
	return { ...folder, win, p: win ? path.win32 : path.posix };
};

const rawOf = (action: ReviewedAction): Record<string, unknown> =>
	action.rawInput && typeof action.rawInput === "object"
		? (action.rawInput as Record<string, unknown>)
		: {};

// Paths

const CREDENTIALS =
	/^(\.env(\.(?!example$|sample$|template$).+)?|\.npmrc|[._]netrc|\.pgpass|\.git-credentials|secrets?\.(json|ya?ml|toml)|service-account.*\.json|id_(rsa|dsa|ecdsa|ed25519)|credentials(\..+)?|.+\.(pem|key|p12|pfx|jks|keystore))$/i;
/** Git runs what its own folder names (hooks, aliases); the others hold sign-ins. */
const PROTECTED_DIRS = new Set([
	".git",
	".ssh",
	".aws",
	".gnupg",
	".kube",
	".docker",
]);

/** `word` as the system opens it from `from`, or null when a step cannot be followed. */
function physical(word: string, from: string, f: Folder): string | null {
	const absolute = f.p.isAbsolute(word);
	const root = absolute ? f.p.parse(word).root : "";
	let at = f.real(absolute ? f.p.resolve(from, root) : from);
	for (const step of word.slice(root.length).split(f.win ? /[\\/]/ : "/")) {
		if (at === null) return null;
		if (step === "" || step === ".") continue;
		at = step === ".." ? f.p.dirname(at) : f.real(f.p.join(at, step));
	}
	return at;
}

/** `target` from the thread's folder, "" for the folder itself; null when it is outside. */
function fromRoot(target: string, f: Folder): string | null {
	for (const r of f.roots) {
		const base = f.real(r);
		if (base === null) continue;
		// path.win32.relative compares without case.
		const rel = f.p.relative(base, target);
		if (rel !== ".." && !rel.startsWith(`..${f.p.sep}`) && !f.p.isAbsolute(rel))
			return rel;
	}
	return null;
}

/** A path that stays in the thread's folder both as written and with its links followed. */
function inside(
	word: string,
	from: string,
	f: Folder,
	root: "root-too" | "below" = "root-too",
): boolean {
	if (word.startsWith("~") || !plainPathText(word, f.platform)) return false;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false;
	// Network and device paths.
	if (f.win && /^[\\/]{2}/.test(word)) return false;
	const asWritten = physical(f.p.resolve(from, word), from, f);
	const followed = physical(word, from, f);
	return [asWritten, followed].every((target) => {
		const rel = target === null ? null : fromRoot(target, f);
		if (rel === null || (rel === "" && root === "below")) return false;
		const steps = rel.split(f.p.sep);
		return (
			!CREDENTIALS.test(steps.at(-1) ?? "") &&
			!steps.some((s) => PROTECTED_DIRS.has(s.toLowerCase()))
		);
	});
}

// File changes

const PATH_KEY =
	/(path|file|filename|dir|directory|folder|destination|uri)s?$|^(source|target|src|dst|dest|from|to|cwd)$/i;
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const DIFF_KEY = /^(diff|patch|patchText)$/;
const DIFF_FILE = /^(?:---|\+\+\+) (?:[ab]\/)?([^\t\r\n]+)/gm;

/** The files an ask shows; null when an entry is not one this code can read. */
function shownPaths(action: ReviewedAction): string[] | null {
	const found: string[] = [];
	for (const list of [action.locations, action.content]) {
		if (list === undefined || list === null) continue;
		if (!Array.isArray(list)) return null;
		for (const entry of list) {
			if (!entry || typeof entry !== "object") return null;
			if (entry.path === undefined || entry.path === null) continue;
			if (typeof entry.path !== "string") return null;
			found.push(entry.path);
		}
	}
	return found;
}

/** Every path an input names: under a path-like key, as a `changes` key, or in a patch. */
function pathsIn(value: unknown, key: string, depth = 0): string[] | null {
	if (depth > 8) return null;
	if (typeof value === "string")
		return [
			...(PATH_KEY.test(key) ? [value] : []),
			...[...value.matchAll(PATCH_FILE)].map((m) => (m[1] ?? "").trim()),
			...(DIFF_KEY.test(key)
				? [...value.matchAll(DIFF_FILE)]
						.map((m) => (m[1] ?? "").trim())
						.filter((p) => p !== "/dev/null")
				: []),
		];
	if (!value || typeof value !== "object") return [];
	const found: string[] = [];
	for (const [k, v] of Object.entries(value)) {
		if (key === "changes" && !Array.isArray(value)) found.push(k);
		const below = pathsIn(v, Array.isArray(value) ? key : k, depth + 1);
		if (!below) return null;
		found.push(...below);
	}
	return found;
}

function fileChangeAllowed(
	action: ReviewedAction,
	raw: Record<string, unknown>,
	f: Folder,
): boolean {
	const start = typeof raw.cwd === "string" ? raw.cwd : f.cwd;
	if (!inside(start, f.cwd, f)) return false;
	const from = f.p.resolve(f.cwd, start);
	const { cwd: _, ...input } = raw;
	const named = pathsIn(input, "");
	const shown = shownPaths(action);
	if (!named || !shown) return false;
	const paths = [...named, ...shown];
	// A move that names one end leaves the other unknown.
	const ends = new Set(paths.map((w) => f.p.resolve(from, w)));
	if (ends.size < (action.kind === "move" ? 2 : 1)) return false;
	return paths.every((w) => w !== "" && inside(w, from, f, "below"));
}

// Commands

/** Input that names no more work than the command does. */
const PLAIN_KEYS = new Set([
	"command",
	"description",
	"title",
	"explanation",
	"timeout",
	"timeout_ms",
	"run_in_background",
	"is_background",
	"cwd",
	"workdir",
]);

/** The command an input holds and the folder it starts in; null when it asks for more, or starts outside. */
function commandAt(
	raw: Record<string, unknown>,
	f: Folder,
): { command: unknown; cwd: string } | null {
	for (const [k, v] of Object.entries(raw))
		if (!PLAIN_KEYS.has(k) && v !== undefined && v !== null && v !== false)
			return null;
	const named = [raw.cwd, raw.workdir].filter((d) => d !== undefined);
	if (named.length > 1) return null;
	const from = named[0] ?? f.cwd;
	if (typeof from !== "string" || !inside(from, f.cwd, f)) return null;
	return { command: raw.command, cwd: f.p.resolve(f.cwd, from) };
}

const isWords = (command: unknown): command is string[] =>
	Array.isArray(command) &&
	command.length > 0 &&
	command.every((w) => typeof w === "string");

/** Some agents join the words into a line for a shell, which would read these as its own. */
const joinsAsLine = (words: string[], f: Folder): boolean =>
	words.some((w) => /[&|<>;()"']/.test(w) || expands(w, f));

function commandAllowed(raw: Record<string, unknown>, f: Folder): boolean {
	const at = commandAt(raw, f);
	if (!at) return false;
	const { command, cwd } = at;
	if (Array.isArray(command))
		return (
			isWords(command) &&
			!joinsAsLine(command, f) &&
			stepAllowed(command, cwd, f)
		);
	if (typeof command !== "string") return false;
	// Git Bash drops a backslash where PowerShell and cmd read a separator: both readings must pass.
	const readings =
		f.win && command.includes("\\")
			? [command, command.replaceAll("\\", "/")]
			: [command];
	return readings.every((line) => lineAllowed(line, cwd, f));
}

/**
 * Text a shell expands or splits where shell-quote does not: variables, substitutions,
 * braces, and line breaks, which shell-quote reads as a space.
 */
const EXPANDS = /[\0\r\n`${}]/;
const EXPANDS_ON_WINDOWS = /[%^]/;
const JOINS = new Set(["&&", "||", "|", ";"]);

const expands = (text: string, f: Folder): boolean =>
	EXPANDS.test(text) || (f.win && EXPANDS_ON_WINDOWS.test(text));

function lineAllowed(line: string, cwd: string, f: Folder): boolean {
	if (expands(line, f)) return false;
	const tokens = parse(line);
	let at = cwd;
	let step: string[] = [];
	let joined: string | null = null;
	let moved = false;
	const endStep = (next: string | null): boolean => {
		const [program, ...args] = step;
		step = [];
		const [to] = args;
		// `cd` counts only where what follows it runs only if it worked.
		if (program === "cd" && joined === null && next === "&&") {
			if (args.length !== 1 || !to || to === "-" || !pathArg(to, at, f))
				return false;
			at = f.p.resolve(at, to);
			moved = true;
			return true;
		}
		// After `;` or `||` a step also runs when that `cd` failed, from the first folder.
		if (moved && (joined === ";" || joined === "||")) return false;
		return program !== undefined && stepAllowed([program, ...args], at, f);
	};
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (typeof token === "string") {
			// cmd.exe does not read a single quote as one, so it may act on what it holds.
			if (f.win && /[&|<>;()]/.test(token)) return false;
			step.push(token);
			continue;
		}
		const op = token && "op" in token ? token.op : null;
		const to = tokens[i + 1];
		if (
			op === ">&" &&
			/^[12]$/.test(step.at(-1) ?? "") &&
			/^[12]$/.test(String(to))
		) {
			step.pop();
			i++;
			continue;
		}
		if (op === ">" && to === "/dev/null") {
			if (/^[12]$/.test(step.at(-1) ?? "")) step.pop();
			i++;
			continue;
		}
		if (!op || !JOINS.has(op) || !endStep(op)) return false;
		joined = op;
	}
	// A trailing `;` ends the line; any other join with nothing after it is not one we know.
	return step.length === 0 ? joined === ";" : endStep(null);
}

function stepAllowed(words: string[], cwd: string, f: Folder): boolean {
	const [program = "", ...args] = words;
	if (RUNNERS.has(program)) return scriptAllowed(program, args, cwd, f);
	return READERS.get(program)?.(args, cwd, f) ?? false;
}

/**
 * An argument that may name a file: in the folder, with no pattern left for the shell to
 * fill in, and no comma, which lists several paths in PowerShell.
 */
const pathArg = (word: string, cwd: string, f: Folder): boolean =>
	!/[*?[\]]/.test(word) &&
	!(f.win && word.includes(",")) &&
	inside(word, cwd, f);

/** Flags and their values: one that names a path must stay inside too. */
function flagArg(word: string, cwd: string, f: Folder): boolean {
	const eq = word.indexOf("=");
	if (word.startsWith("--") && eq > 0)
		return pathArg(word.slice(eq + 1), cwd, f);
	return !/[\\/~*?[\]]|\.\./.test(word);
}

const argsStayInside = (args: string[], cwd: string, f: Folder): boolean =>
	args.every((a) =>
		a.startsWith("-") ? flagArg(a, cwd, f) : pathArg(a, cwd, f),
	);

type Reader = (args: string[], cwd: string, f: Folder) => boolean;

const flagsOf = (args: string[]) => args.filter((a) => a.startsWith("-"));

/** The options a program is known by here: single letters, then long names split by spaces. */
const options = (letters: string, names = ""): RegExp =>
	new RegExp(
		`^(?:--${letters && `|-[${letters}]+`}${names && `|--(?:${names.trim().split(/\s+/).join("|")})(?:=.*)?`})$`,
	);

const known = (args: string[], flags: RegExp): boolean =>
	flagsOf(args).every((a) => flags.test(a));

/** A program that only reads, given no option but the ones in `flags`. */
const reads =
	(flags: RegExp): Reader =>
	(args, cwd, f) =>
		known(args, flags) && argsStayInside(args, cwd, f);

/** A search: its first plain word is the pattern, unless a flag gives the pattern or takes its place. */
const searches =
	(flags: RegExp): Reader =>
	(args, cwd, f) => {
		if (!known(args, flags)) return false;
		const patternInFlags = flagsOf(args).some((a) =>
			/^-[^-]*[ef]|^--(re|fi)|^--$/.test(a),
		);
		const first = args.findIndex((a) => !a.startsWith("-"));
		// After a long flag with no `=`, the word can be that flag's value.
		const isPattern =
			!patternInFlags && !/^--[^=]+$/.test(args[first - 1] ?? "");
		return argsStayInside(
			args.filter((_, i) => !(isPattern && i === first)),
			cwd,
			f,
		);
	};

const FIND_PATTERNS = new Set([
	"-name",
	"-iname",
	"-path",
	"-ipath",
	"-regex",
	"-iregex",
	"-wholename",
]);

/** Not -exec, -ok, -delete, -fprint or -fls, which act, nor -L and -follow, which leave by a link. */
const FIND_TESTS = new Set([
	"-type",
	"-maxdepth",
	"-mindepth",
	"-size",
	"-empty",
	"-mtime",
	"-mmin",
	"-newer",
	"-not",
	"-a",
	"-and",
	"-o",
	"-or",
	"-prune",
	"-print",
	"-print0",
]);

const READERS = new Map<string, Reader>([
	["pwd", reads(options("LP"))],
	[
		"ls",
		reads(
			options(
				"aAlhrtRS1dFgiknopscuUCmx",
				"all almost-all human-readable recursive reverse size directory classify color sort time full-time group-directories-first inode",
			),
		),
	],
	[
		"cat",
		reads(
			options(
				"nbsAeEtTuv",
				"number number-nonblank show-all show-ends show-tabs squeeze-blank",
			),
		),
	],
	["head", reads(options("ncqv0-9", "lines bytes quiet verbose"))],
	["tail", reads(options("ncqv0-9", "lines bytes quiet verbose"))],
	["wc", reads(options("lwcmL", "lines words bytes chars max-line-length"))],
	[
		"du",
		reads(
			options(
				"shacdkmbx0-9",
				"summarize human-readable all total max-depth apparent-size bytes",
			),
		),
	],
	["stat", reads(options("cft", "format printf terse"))],
	["basename", reads(options("asz", "multiple suffix"))],
	["dirname", reads(options("z"))],
	[
		"cut",
		reads(
			/^(--|-d.?|-[bcf][\d,-]*|-s|--(delimiter|fields|characters|bytes)=.+)$/,
		),
	],
	["cmp", reads(options("bls", "print-bytes verbose silent quiet"))],
	[
		"diff",
		reads(
			options(
				"ubBwiqrcsyNaUp0-9",
				"unified brief recursive side-by-side ignore-all-space ignore-space-change ignore-blank-lines ignore-case new-file color",
			),
		),
	],
	["which", reads(options("a"))],
	["true", (args) => args.length === 0],
	["echo", () => true],
	// Not -R, which follows links out of the folder.
	[
		"grep",
		searches(
			options(
				"abcEFGHhiIlLnoPqrsvwxABCem0-9",
				`regexp ignore-case line-number recursive include exclude exclude-dir files-with-matches
				files-without-match count word-regexp line-regexp fixed-strings extended-regexp perl-regexp
				invert-match only-matching max-count context after-context before-context color no-messages
				with-filename no-filename text quiet`,
			),
		),
	],
	// Not --pre, --hostname-bin or -z, which run a program, nor -L, which follows links.
	[
		"rg",
		searches(
			options(
				"acFgiIHlnNoPqsStTuUvwxABCeMm0-9",
				`regexp ignore-case smart-case case-sensitive line-number no-line-number files
				files-with-matches files-without-match count count-matches hidden no-ignore glob iglob type
				type-not fixed-strings word-regexp line-regexp multiline max-count max-depth max-columns context
				after-context before-context only-matching invert-match heading no-heading with-filename
				no-filename color json stats sort sortr column trim pcre2 text vimgrep quiet`,
			),
		),
	],
	// sort writes with -o and runs a program with --compress-program, so only these flags pass.
	[
		"sort",
		(args, cwd, f) =>
			flagsOf(args).every((a) =>
				/^-([bdfghinrRsuVcC]+|k[\d.,a-zA-Z]*|t.?)$/.test(a),
			) && argsStayInside(args, cwd, f),
	],
	// uniq's second file is its output.
	[
		"uniq",
		(args, cwd, f) =>
			flagsOf(args).every((a) => /^-[cdui]+$/.test(a)) &&
			args.length - flagsOf(args).length <= 1 &&
			argsStayInside(args, cwd, f),
	],
	// sed can write files and run programs; only printing a range of lines passes.
	[
		"sed",
		([n, range, ...files], cwd, f) =>
			n === "-n" &&
			/^\d+(,(\d+|\$))?p$/.test(range ?? "") &&
			files.every((a) => !a.startsWith("-") && pathArg(a, cwd, f)),
	],
	[
		"find",
		(args, cwd, f) =>
			flagsOf(args).every((a) => FIND_PATTERNS.has(a) || FIND_TESTS.has(a)) &&
			argsStayInside(
				args.filter((_, i) => !FIND_PATTERNS.has(args[i - 1] ?? "")),
				cwd,
				f,
			),
	],
	["git", gitReads],
]);

/** Not --output, which writes a file, nor --ext-diff and --textconv, which run programs. */
const GIT_HISTORY = options(
	"pusSGwbMCniz0-9",
	`stat shortstat numstat name-only name-status summary compact-summary raw check cached staged
	merge-base patch no-patch unified word-diff color no-color minimal diff-filter find-renames no-renames
	ignore-all-space ignore-space-change no-ext-diff no-textconv exit-code quiet oneline graph decorate
	no-decorate all branches tags remotes max-count skip since until after before author grep format pretty
	abbrev-commit date follow reverse merges no-merges first-parent topo-order date-order`,
);

const GIT_READERS = new Map<string, RegExp>([
	[
		"status",
		options(
			"sbuvz",
			"short branch porcelain long verbose untracked-files ignored show-stash ahead-behind no-ahead-behind",
		),
	],
	["diff", GIT_HISTORY],
	["log", GIT_HISTORY],
	["show", GIT_HISTORY],
	["blame", options("LwMCsenp0-9", "porcelain line-porcelain date")],
	[
		"rev-parse",
		options(
			"q",
			"show-toplevel show-prefix show-cdup abbrev-ref short verify quiet git-dir git-common-dir is-inside-work-tree",
		),
	],
	[
		"ls-files",
		options(
			"cdmostuvz",
			"cached deleted modified others stage unmerged exclude-standard error-unmatch full-name",
		),
	],
	[
		"describe",
		options("", "tags always abbrev long dirty all exact-match first-parent"),
	],
]);

/** Git commands that read. `git -c`, `-C` and other flags before the command are not known here. */
function gitReads(args: string[], cwd: string, f: Folder): boolean {
	const [sub = "", ...rest] = args;
	if (sub === "branch")
		return rest.every((a) =>
			/^(-[arv]+|--(all|remotes|list|show-current|verbose))$/.test(a),
		);
	const flags = GIT_READERS.get(sub);
	return !!flags && reads(flags)(rest, cwd, f);
}

const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PROJECT_SCRIPT = /^(test|build|lint|typecheck|type-check)(:[\w:.-]+)?$/;

/**
 * A test, build or lint script the project's own `package.json` names. What the script does is
 * the project's: a change to it was itself reviewed or inside the folder.
 */
function scriptAllowed(
	runner: string,
	args: string[],
	cwd: string,
	f: Folder,
): boolean {
	const ran = args[0] === "run";
	const [script = "", ...rest] = ran ? args.slice(1) : args;
	if (!PROJECT_SCRIPT.test(script)) return false;
	// `bun test` and `bun build` are bun's own commands, and npm runs only `test` without `run`.
	if (!ran && (runner === "bun" || (runner === "npm" && script !== "test")))
		return false;
	if (!scriptsFor(cwd, f)?.includes(script)) return false;
	// Before `--` a flag is the runner's, and can point it at another folder or shell.
	const dashes = rest.indexOf("--");
	const own = dashes < 0 ? rest : rest.slice(0, dashes);
	return (
		!own.some((a) => a.startsWith("-")) &&
		argsStayInside(
			rest.filter((_, i) => i !== dashes),
			cwd,
			f,
		)
	);
}

/** The scripts of the nearest `package.json`, from `cwd` up to the thread's folder. */
function scriptsFor(cwd: string, f: Folder): readonly string[] | null {
	for (let dir = f.real(cwd); dir !== null && fromRoot(dir, f) !== null; ) {
		const scripts = f.scripts(dir);
		if (scripts) return scripts;
		const up = f.p.dirname(dir);
		if (up === dir) return null;
		dir = up;
	}
	return null;
}

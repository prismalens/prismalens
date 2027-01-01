// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What an agent's action touches: whether a file change stays in the thread's folders, and
 * whether a command only opens a pull request. Whatever it can't read counts as neither.
 */
import path from "node:path";
import { type OpensPr, prCreateFiles, readOpenPr } from "./open-pr-command.js";
import { plainPathText } from "./written-path.js";

/** The folder a thread works in, and what is read of the disk there. */
export interface ThreadFolder {
	/** The folders a change may land in. */
	roots: readonly string[];
	/** Where the agent's shell starts. */
	cwd: string;
	platform: NodeJS.Platform;
	/** Symlinks resolved; the path itself when nothing is there, null for a broken link or an unreadable path. */
	real(p: string): string | null;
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

/**
 * True for a command that only opens a pull request for one of the thread's own checkouts, reading no
 * file outside the thread's folder. Auto runs it without asking; a push is still asked about.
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

/** Text a shell expands or splits: variables, substitutions, braces and line breaks. */
const EXPANDS = /[\0\r\n`${}]/;
const EXPANDS_ON_WINDOWS = /[%^]/;

const expands = (text: string, f: Folder): boolean =>
	EXPANDS.test(text) || (f.win && EXPANDS_ON_WINDOWS.test(text));

/**
 * An argument that may name a file: in the folder, with no pattern left for the shell to
 * fill in, and no comma, which lists several paths in PowerShell.
 */
const pathArg = (word: string, cwd: string, f: Folder): boolean =>
	!/[*?[\]]/.test(word) &&
	!(f.win && word.includes(",")) &&
	inside(word, cwd, f);

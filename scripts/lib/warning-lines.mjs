// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The WARN and ERROR lines in a tool's output, and the ones no allowlist entry names (#1372).
// One parser for the install, build, unit-test and E2E server-log checks; each has its own list.
import { readFileSync } from "node:fs";

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are control characters.
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
/** A GitHub Actions log line's timestamp, so a downloaded log parses like live output. */
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;

/** @typedef {{ kind: string, message: string, line: number }} Warning */

/**
 * Each pattern names a source and the part of its line that is the message.
 * @type {[string, RegExp][]}
 */
const LINE_PATTERNS = [
	// Nest's ConsoleLogger: `[Nest] 123  - 12/08/2026, 4:53:36 PM    WARN [Context] message`.
	[
		"nest",
		/^\[Nest\]\s+\d+\s+-\s+.*?\s(?:WARN|ERROR|FATAL)\s+(\[[^\]]+\]\s.*)$/,
	],
	// apps/runtime/src/host/logger through pino-pretty: `WARN: message {"context":"Cron"}`.
	["pino", /^(?:WARN|ERROR|FATAL): (.*?)(?:\s\{".*\})?$/],
	// `(node:123) [DEP0190] DeprecationWarning: …` and Node's other process warnings.
	["node", /^\(node:\d+\) ((?:\[\w+\] )?\w*Warning: .*)$/],
	// Turbo: ` WARNING  no output files found for task …`.
	["turbo", /^\s*WARNING\s+(.*)$/],
	// pnpm: ` WARN  deprecated x@1`, ` WARN  Issues with peer dependencies found`.
	["pnpm", /^\s*WARN\s+(.*)$/],
	// Vite's and Rolldown's: `(!) Some chunks are larger …`, `[INEFFECTIVE_DYNAMIC_IMPORT] …`.
	["vite", /^\(!\) (.*)$/],
	["vite", /^(\[[A-Z][A-Z_]+\] .*)$/],
	// Vite's dev and SSR logger: `6:06:59 AM [vite] (ssr) warning: invalid import …`.
	[
		"vite",
		/^\d{1,2}:\d{2}:\d{2}(?: [AP]M)? \[vite\] (?:\(\w+\) )?(?:warning|error): (.*)$/,
	],
	// Any tool's `Warning: …` line, such as TanStack Router's route generator.
	["warning", /^Warning: (.*)$/],
];

/** The explanation React prints under its act(...) warnings: part of that warning, not one of its own. */
const CONTINUATION =
	/^(When testing, code that (causes React state updates|resolves suspended data) should be wrapped into act|act\(\(\) => \{$|\}\);$|\/\* assert on the output \*\/$|This ensures that you're testing the behavior)/;

/**
 * Where a Vitest console block that starts at `from` ends. Vitest batches several console calls
 * under one header and a message may hold blank lines, so it ends at the next header, or at a
 * blank line followed by a line that starts with no letter (` ✓ file`, `>`, `=====`).
 */
function blockEnd(/** @type {string[]} */ lines, /** @type {number} */ from) {
	for (let j = from; j < lines.length; j++) {
		const l = lines[j] ?? "";
		if (/^(stderr|stdout) \| /.test(l)) return j;
		if (l.trim() === "" && !/^[A-Za-z]/.test(lines[j + 1] ?? "")) return j;
	}
	return lines.length;
}

/** Vitest's result line for a file, after the start of a message it landed in: ` ✓ src/a.test.ts (8 tests) 229ms`. */
const CUT =
	/^(.*?) [✓×❯↓] +(?:\|?[\w-]+\|? +)?\S+\.(?:test|spec)\.\w+ \(\d+ tests?\b[^)]*\)(?: \d+ms)?$/;

/**
 * Rejoins each message of the console block at `from` that a result line cut in two. Vitest's stderr
 * reaches Turbo through a pipe that takes 64 KiB at a time, so its stdout can land inside a message.
 */
function rejoin(
	/** @type {string[]} */ lines,
	/** @type {number[]} */ numbers,
	/** @type {number} */ from,
) {
	let end = blockEnd(lines, from + 1);
	for (let i = from; i < end; i++) {
		const start = lines[i]?.match(CUT)?.[1];
		if (!start?.trim()) continue;
		let rest = i + 1;
		while (/^\s+[✓×❯↓→] /.test(lines[rest] ?? "")) rest++;
		lines.splice(i, rest - i + 1, start + (lines[rest] ?? ""));
		numbers.splice(i + 1, rest - i);
		end = blockEnd(lines, from + 1);
	}
}

/**
 * The warning lines of `text`, in order.
 * Each message of a Vitest console block (`stderr | file > test`) counts, under its file.
 * A boxed notice (`╭ Warning ─…`) counts once, as its first line of text.
 * @param {string} text
 * @returns {Warning[]}
 */
export function findWarnings(text) {
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.replace(STAMP, "").replace(ANSI, ""));
	const numbers = lines.map((_, i) => i + 1);
	/** @type {Warning[]} */
	const found = [];
	for (let i = 0; i < lines.length; i++) {
		if (/^stderr \| /.test(lines[i] ?? "")) rejoin(lines, numbers, i);
		const l = lines[i] ?? "";
		const line = numbers[i] ?? 0;
		const block = l.match(/^stderr \| (\S+)(?: > .*)?$/);
		if (block) {
			const end = blockEnd(lines, i + 1);
			for (let j = i + 1; j < end; j++) {
				const m = lines[j] ?? "";
				if (m.trim() === "" || /^\s/.test(m) || CONTINUATION.test(m)) continue;
				found.push({
					kind: "console",
					message: `${block[1]}: ${m.trim()}`,
					line: numbers[j] ?? 0,
				});
			}
			i = end - 1;
			continue;
		}
		if (/^╭ (Warning|WARN)\b/.test(l)) {
			const first = lines
				.slice(i + 1)
				.map((x) => x.replace(/^│|│$/g, "").trim())
				.find((x) => x !== "");
			found.push({ kind: "box", message: first ?? "", line });
			continue;
		}
		// The app's log file: pino JSON, 40 is warn, 50 error, 60 fatal.
		const json = l.match(/^\{"level":(\d+),/);
		if (json) {
			if (Number(json[1]) >= 40) {
				const rec = parseJson(l);
				// A Prisma error spans lines; as one line an entry can name the whole of it.
				const msg = String(rec.msg ?? "")
					.replace(/\s+/g, " ")
					.trim();
				found.push({
					kind: "pino",
					message: `${rec.context ? `[${rec.context}] ` : ""}${msg}`,
					line,
				});
			}
			continue;
		}
		for (const [kind, re] of LINE_PATTERNS) {
			const m = l.match(re);
			if (m) {
				const context = kind === "pino" && l.match(/"context":"([^"]+)"/);
				const message = (m[1] ?? "").trim();
				found.push({
					kind,
					message: context ? `[${context[1]}] ${message}` : message,
					line,
				});
				break;
			}
		}
	}
	return found;
}

/** A log record, or an empty one when a line was cut mid-write. */
function parseJson(/** @type {string} */ line) {
	try {
		return JSON.parse(line);
	} catch {
		return { msg: line };
	}
}

/** @typedef {{ match: string, why: string, ref: string }} AllowEntry */

/**
 * Reads a check's allowlist. Every entry carries a reason and an issue or flake pointer.
 * @param {string} file
 * @returns {AllowEntry[]}
 */
export function readAllowlist(file) {
	/** @type {AllowEntry[]} */
	const entries = JSON.parse(readFileSync(file, "utf8")).allow;
	for (const e of entries) {
		if (!e.match || !e.why || !/^(#\d+|docs\/)/.test(e.ref ?? ""))
			throw new Error(
				`${file}: every entry needs match, why and ref (an issue #n or a docs/ path): ${JSON.stringify(e)}`,
			);
		new RegExp(e.match);
	}
	return entries;
}

/**
 * The warnings no entry matches; an entry's `match` is a regex over `kind: message`.
 * @param {Warning[]} warnings
 * @param {AllowEntry[]} allow
 */
export function unexpected(warnings, allow) {
	const res = allow.map((e) => new RegExp(e.match));
	return warnings.filter(
		(w) => !res.some((re) => re.test(`${w.kind}: ${w.message}`)),
	);
}

/** One line per distinct message, with its count, for a person to read or an allowlist to start from. */
export function summarize(/** @type {Warning[]} */ warnings) {
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const w of warnings) {
		const key = `${w.kind}: ${w.message}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return [...counts].map(([k, n]) => (n > 1 ? `${k} (×${n})` : k));
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** `pl --version` on a Windows `.cmd` shim: Node cannot spawn one without cmd.exe (#634). */
import {
	resolveOnPath,
	windowsProgram,
} from "@prismalens/config/harness-selection";

/** `.cmd`/`.bat` — the npm shim extensions Node's own spawn cannot exec directly on Windows. */
const CMD_SHIM_RE = /\.(cmd|bat)$/i;

// Port of cross-spawn 7.1.2's batch-file escaping (cross-spawn@7.1.2 lib/util/escape.js:
// batchCommand, batchArgument). Batch files re-parse their arguments (%*, "%~1"), so ^-escapes are consumed
// by the first parse; double quotes keep metacharacters literal in both. Same approach as Rust after CVE-2024-24576.
const LINE_BREAK_RE = /[\r\n]/;

function assertNoLineBreaks(arg: string): void {
	// cmd.exe ends a command at CR or LF and they cannot be escaped, so one would be command injection.
	if (LINE_BREAK_RE.test(arg)) {
		throw new TypeError(
			"The command and its arguments cannot contain line breaks when executed through cmd.exe",
		);
	}
}

// %VAR% expands even inside quotes or after ^; `%%cd:~,%` is an empty substring of %cd% that breaks the expansion.
function escapePercent(arg: string): string {
	return arg.replace(/%/g, "%%cd:~,%");
}

/**
 * Quote an argument so a Microsoft C runtime program parses it back verbatim: backslashes are special only
 * before a double quote or the closing one. A loop, not a regex, so crafted input cannot backtrack.
 */
function quoteArgument(arg: string, escapedQuote: string): string {
	let quoted = '"';
	let backslashes = 0;
	for (const char of arg) {
		if (char === "\\") {
			backslashes += 1;
			continue;
		}
		quoted +=
			char === '"'
				? "\\".repeat(backslashes * 2) + escapedQuote
				: "\\".repeat(backslashes) + char;
		backslashes = 0;
	}
	return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}

/**
 * Escape the command of a `cmd.exe /d /e:on /v:off /s /c "<line>"` invocation that runs a batch file.
 * Port of cross-spawn 7.1.2 `escapeBatchCommand`. A file name cannot hold a double quote, so a command
 * containing one is rejected rather than quoted.
 */
export function escapeBatchCommand(command: string): string {
	assertNoLineBreaks(command);
	if (command.includes('"')) {
		throw new TypeError(
			"The command cannot contain double quotes when executed through cmd.exe",
		);
	}
	return `"${escapePercent(command)}"`;
}

/**
 * Escape one argument of a batch-file invocation: quote it, double its inner quotes, neutralise `%`.
 * Port of cross-spawn 7.1.2 `escapeBatchArgument`.
 */
export function escapeBatchArgument(arg: string): string {
	const str = `${arg}`;
	assertNoLineBreaks(str);
	return escapePercent(quoteArgument(str, '""'));
}

/**
 * Windows cannot `execve` a `.cmd`/`.bat` shim directly (Node's own spawn throws
 * `EINVAL` — the file has no PE header, only `cmd.exe` knows how to run it), which
 * is exactly what an npm-installed harness binary is on that platform. On `win32`,
 * when `command` itself ends `.cmd`/`.bat` or the copy `resolveOnPath` would find
 * does, this re-plans the spawn as `cmd.exe /d /e:on /v:off /s /c "<quoted command + args>"`
 * (`/d` skips AutoRun registry commands, `/e:on` is needed by the `%cd:~,%` trick,
 * `/v:off` stops `!VAR!` expanding, `/s` keeps the quoting below literal) with
 * `windowsVerbatimArguments: true` so Node does not re-escape what is already a
 * hand-built cmd.exe command line. `shell: true` is never used — it is the
 * injection surface CVE-2024-27980 closed, and this plan is the escaped
 * alternative. Every other platform, and every non-shim command, is unchanged.
 * Throws `TypeError` on a line break in the command or an argument, or a `"` in the command.
 */
export function windowsSpawnPlan(
	command: string,
	args: string[],
	platform: NodeJS.Platform = process.platform,
): {
	command: string;
	args: string[];
	options: { windowsVerbatimArguments?: boolean };
} {
	if (platform !== "win32") return { command, args, options: {} };
	const resolved = resolveOnPath(command);
	// A bare name goes to cmd.exe as its resolved path, so cmd.exe's own lookup cannot pick another file.
	const target = CMD_SHIM_RE.test(command) ? command : resolved;
	if (target === null || !CMD_SHIM_RE.test(target))
		return { command, args, options: {} };
	const line = [
		escapeBatchCommand(target),
		...args.map(escapeBatchArgument),
	].join(" ");
	return {
		// Not ComSpec: the line is written for cmd.exe.
		command: windowsProgram("System32", "cmd.exe"),
		args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`],
		options: { windowsVerbatimArguments: true },
	};
}

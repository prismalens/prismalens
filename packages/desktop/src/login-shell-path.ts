// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A GUI-launched app on macOS or Linux inherits a minimal PATH and no shell
 * rc, so `git`, `claude` and every harness the user installed through their
 * shell are invisible to it. Ask the login shell what PATH it would give an
 * interactive session, and hand that to the backend. The same call reads the
 * env vars that move an agent's history (#1239), such as `CODEX_HOME`.
 */

import { execFile } from "node:child_process";

// An interactive shell may print a banner or rc output around the values.
const START = "__PRISMALENS_PATH_START__";
const END = "__PRISMALENS_PATH_END__";
const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The login shell's value of each of `names` (set and non-empty only); undefined when the shell can't be asked. */
export function readLoginShellEnv(
	names: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
	timeoutMs = 5_000,
): Promise<Record<string, string> | undefined> {
	if (process.platform === "win32") return Promise.resolve(undefined);
	const safe = names.filter((n) => VAR.test(n));
	const shell = env.SHELL || "/bin/sh";
	const script = safe
		.map((n) => `printf "%s%s%s%s" "${START}" "${n}=" "$${n}" "${END}"`)
		.join("; ");
	return new Promise((resolve) => {
		execFile(
			shell,
			["-ilc", script],
			{ timeout: timeoutMs, env },
			(error, stdout) => {
				if (error) return resolve(undefined);
				const out: Record<string, string> = {};
				let at = 0;
				for (;;) {
					const start = stdout.indexOf(START, at);
					if (start === -1) break;
					const end = stdout.indexOf(END, start + START.length);
					if (end === -1) break;
					const pair = stdout.slice(start + START.length, end);
					const eq = pair.indexOf("=");
					const name = pair.slice(0, eq);
					const value = pair.slice(eq + 1).trim();
					if (eq > 0 && safe.includes(name) && value) out[name] = value;
					at = end + END.length;
				}
				resolve(Object.keys(out).length ? out : undefined);
			},
		);
	});
}

export async function readLoginShellPath(
	env: NodeJS.ProcessEnv = process.env,
	timeoutMs = 5_000,
): Promise<string | undefined> {
	return (await readLoginShellEnv(["PATH"], env, timeoutMs))?.PATH;
}

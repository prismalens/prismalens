// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Claude Code's launch arguments as the map its adapter takes (`extraArgs`, one value a flag);
 * a string says why they can't be one.
 */
export function flagMap(
	args: readonly string[],
): Record<string, string | null> | string {
	const out: Record<string, string | null> = {};
	let open: string | null = null;
	for (const arg of args) {
		const flag = /^--([A-Za-z][\w-]*)(?:=(.*))?$/s.exec(arg);
		if (flag) {
			const [, name, value] = flag as unknown as [string, string, string?];
			if (Object.hasOwn(out, name)) return `--${name} can be given once.`;
			out[name] = value ?? null;
			open = value === undefined ? name : null;
		} else if (open && !arg.startsWith("-")) {
			out[open] = arg;
			open = null;
		} else return `Write ${arg} as --name or --name value.`;
	}
	return out;
}

const posixQuote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

/** One argument for the C runtime, then for cmd.exe; `reads` is how many batch files expand it. */
function cmdQuote(arg: string, reads: number): string {
	let out = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
	for (let i = 0; i < reads; i++)
		out = out.replace(/[()[\]!^"`<>&|;, *?]/g, "^$&");
	return out.replaceAll("%", "%%");
}

/**
 * A program that runs `program` with `args` ahead of its own, for an adapter that starts
 * its agent's CLI by path alone.
 */
export function programWithArgs(
	program: string,
	args: readonly string[],
	platform: NodeJS.Platform = process.platform,
): { name: string; content: string } {
	if (platform !== "win32")
		return {
			name: "agent",
			content: `#!/bin/sh\nexec ${[program, ...args].map(posixQuote).join(" ")} "$@"\n`,
		};
	const batch = /\.(cmd|bat)$/i.test(program);
	return {
		name: "agent.cmd",
		content: `@"${program.replaceAll("%", "%%")}" ${args.map((a) => cmdQuote(a, batch ? 2 : 1)).join(" ")} %*\r\n`,
	};
}

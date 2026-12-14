#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import { type CommandDef, defineCommand, runMain, showUsage } from "citty";
import consola from "consola";
import { cliVersion } from "../src/version.js";

// The AI SDK's one-time "AI SDK Warning System" banner prints via console.info
// (STDOUT) mid-run — noise in the live timeline and corruption in piped JSON.
// Off for the whole CLI; real per-warning notices still reach stderr via
// process.emitWarning.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

// consola right-aligns a clock time on every TTY line; piped output never had
// one, and the log files keep their own timestamps (#673).
consola.options.formatOptions.date = false;

// npm's launcher asks for a stop over IPC (LAUNCHER_STOP_MESSAGE, #717); `pl up` handles it
// in the API, every other command stops as a SIGTERM would stop it. Unref'd so a short
// command still exits while the launcher holds the channel open.
if (process.channel && process.argv[2] !== "up") {
	process.on("message", (message) => {
		if (message === "prismalens:stop") process.kill(process.pid, "SIGTERM");
	});
	process.channel.unref();
}

const originalEmit = process.emit;
process.emit = ((name: string, ...args: unknown[]) => {
	if (
		name === "warning" &&
		(args[0] as Error)?.name === "ExperimentalWarning" &&
		(args[0] as Error)?.message?.includes("SQLite")
	) {
		return false;
	}
	return originalEmit.apply(process, [name, ...args] as Parameters<
		typeof originalEmit
	>);
}) as typeof process.emit;

// The home is settled before any command runs, so a refused one changes nothing (fslayout1 §2.1).
const argv = process.argv.slice(2);
const flag = (name: string) => {
	const at = argv.findIndex((a) => a === name || a.startsWith(`${name}=`));
	if (at === -1) return undefined;
	const arg = argv[at] as string;
	return arg.includes("=")
		? arg.slice(arg.indexOf("=") + 1)
		: (argv[at + 1] ?? "");
};
if (flag("--workspace") !== undefined) {
	consola.error(
		"--workspace was replaced by --home in 0.6.0; pass --home <same folder>",
	);
	process.exit(1);
}
const homeFlag = flag("--home");
if (homeFlag === "") {
	consola.error("--home needs a folder, got an empty value");
	process.exit(1);
}
if (homeFlag) process.env.PRISMALENS_HOME = resolve(homeFlag);
const asksHelp = ["--help", "-h", "--version", "-v"].some((a) =>
	argv.includes(a),
);
if (argv.length > 0 && !asksHelp) {
	const { homePaths, HomePathsError, setHomeCreator } = await import(
		"@prismalens/config"
	);
	setHomeCreator(cliVersion());
	// Set-aside acts on the 0.5 workspace the inspection refuses; its own checks run in reset.
	const settingAside = argv[0] === "reset" && argv.includes("--set-aside");
	try {
		homePaths(process.env, process.platform, { inspect: !settingAside });
	} catch (error) {
		if (!(error instanceof HomePathsError)) throw error;
		consola.error(error.message);
		process.exit(1);
	}
}

/**
 * Lazily import a command body's default export from src/cli. The specifier is
 * held in a variable so the bundler leaves this as a genuine runtime `import()`
 * (resolved against the sibling command modules emitted next to this bin)
 * instead of trying to inline the whole command set into the fast-path bin.
 */
const lazy = (name: string) => (): Promise<CommandDef> => {
	const modulePath = `../src/cli/${name}.js`;
	return import(modulePath).then((m) => m.default as CommandDef);
};

const main = defineCommand({
	meta: {
		name: "prismalens",
		version: cliVersion(),
		description:
			"Run and check a PrismaLens install. The npm launcher requires Node.js 24.14.0 or later for proxy support. On first run it downloads the runtime (about 100 MB).",
	},
	subCommands: {
		up: lazy("up"),
		doctor: lazy("doctor"),
		pair: lazy("pair"),
		clean: lazy("clean"),
		reset: lazy("reset"),
		upgrade: lazy("upgrade"),
		service: lazy("service"),
	},
});

runMain(main, {
	showUsage: async (cmd, parent) => {
		const rawArgs = process.argv.slice(2);
		if (
			rawArgs.includes("--help") ||
			rawArgs.includes("-h") ||
			rawArgs.length === 0
		) {
			await showUsage(cmd, parent);
		} else {
			const cmdName = `pl${rawArgs[0] && !rawArgs[0].startsWith("-") ? ` ${rawArgs[0]}` : ""}`;
			consola.info(`Run \`${cmdName} --help\` for usage.`);
		}
	},
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Open in editor (#1024 decision 7): each editor gets an argument array and no
 * shell. On Windows an editor's executable is found through PATH and PATHEXT.
 */
import { spawn } from "node:child_process";
import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { personEnv } from "@prismalens/agent-host";
import { spawnProgram } from "@prismalens/agent-host/spawn";
import { type Editor, FOLDER_APPS, type FolderAppId } from "@prismalens/wire";

type Exists = (path: string) => boolean | Promise<boolean>;

interface AppSpec {
	/** Executables tried in order; the first on PATH wins. */
	bins?: string[];
	/** Where it is when PATH doesn't name it. */
	find?: (
		env: PathEnv,
		exists: Exists,
	) => string | null | Promise<string | null>;
	/** The only system it is on; absent is any. */
	on?: NodeJS.Platform;
	args: (target: string, line?: number) => string[];
}

const goto = (target: string, line?: number) =>
	line ? ["--goto", `${target}:${line}`] : [target];
const suffix = (target: string, line?: number) =>
	line ? [`${target}:${line}`] : [target];

/** How each app of `FOLDER_APPS` is found and started. */
export const APPS: Record<FolderAppId, AppSpec> = {
	vscode: { bins: ["code"], args: goto },
	cursor: { bins: ["cursor"], args: goto },
	zed: { bins: ["zed", "zeditor"], args: suffix },
	jetbrains: {
		bins: [
			"idea",
			"webstorm",
			"pycharm",
			"goland",
			"phpstorm",
			"rider",
			"clion",
		],
		args: (target, line) =>
			line ? ["--line", String(line), target] : [target],
	},
	sublime: { bins: ["subl"], args: suffix },
	"windows-terminal": {
		on: "win32",
		bins: ["wt"],
		// An unescaped `;` starts its next command.
		args: (target) => ["-d", target.replaceAll(";", "\\;")],
	},
	"git-bash": {
		on: "win32",
		// Beside the git on PATH: `Git\cmd\git.exe` or `Git\mingw64\bin\git.exe`.
		find: async (env, exists) => {
			const git = await findOnPath("git", env, exists);
			if (!git) return null;
			const up = dirname(dirname(git));
			for (const dir of [up, dirname(up)]) {
				const bash = join(dir, "git-bash.exe");
				if (await exists(bash)) return bash;
			}
			return null;
		},
		args: (target) => [`--cd=${target}`],
	},
	"macos-terminal": {
		on: "darwin",
		find: () => "open",
		args: (target) => ["-a", "Terminal", target],
	},
	iterm2: {
		on: "darwin",
		find: async (_env, exists) =>
			(await exists("/Applications/iTerm.app/Contents/MacOS/iTerm2"))
				? "open"
				: null,
		args: (target) => ["-a", "iTerm", target],
	},
	"gnome-terminal": {
		on: "linux",
		bins: ["gnome-terminal"],
		args: (target) => [`--working-directory=${target}`],
	},
	konsole: {
		on: "linux",
		bins: ["konsole"],
		args: (target) => ["--workdir", target],
	},
};

export interface PathEnv {
	platform: NodeJS.Platform;
	PATH?: string;
	PATHEXT?: string;
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch (e) {
		// A Windows Store app on PATH is an alias that starts but can't be followed.
		if ((e as NodeJS.ErrnoException).code !== "EACCES") return false;
		try {
			return (await lstat(path)).isSymbolicLink();
		} catch {
			return false;
		}
	}
}

const hereEnv = (): PathEnv => ({
	platform: process.platform,
	PATH: process.env.PATH ?? process.env.Path,
	PATHEXT: process.env.PATHEXT,
});

/** The executable `bin` resolves to on PATH; Windows also tries each PATHEXT extension. */
export async function findOnPath(
	bin: string,
	env: PathEnv = hereEnv(),
	exists: Exists = isFile,
): Promise<string | null> {
	const win = env.platform === "win32";
	const exts = win
		? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
		: [""];
	for (const dir of (env.PATH ?? "").split(win ? ";" : ":").filter(Boolean))
		for (const ext of exts) {
			const candidate = join(dir, bin + ext);
			if (await exists(candidate)) return candidate;
		}
	return null;
}

/** Every known editor and terminal on this computer, in the menu's order. */
export async function detectEditors(
	env: PathEnv = hereEnv(),
	exists: Exists = isFile,
): Promise<Editor[]> {
	const found = await Promise.all(
		FOLDER_APPS.map(async (app): Promise<Editor[]> => {
			const { on, bins = [], find } = APPS[app.id];
			if (on && on !== env.platform) return [];
			let command = (await find?.(env, exists)) ?? null;
			for (const bin of bins) command ??= await findOnPath(bin, env, exists);
			return command ? [{ ...app, command }] : [];
		}),
	);
	return found.flat();
}

/** The file or folder inside `root`; null for a path that leaves it. */
export function insideRoot(root: string, path?: string): string | null {
	if (!path) return resolve(root);
	if (isAbsolute(path)) return null;
	const target = resolve(root, path);
	const rel = relative(resolve(root), target);
	if (rel.startsWith("..") || isAbsolute(rel)) return null;
	return target;
}

/**
 * {@link insideRoot}, then the same check on the real paths, so a junction or link inside
 * `root` that points outside it is refused; null too when the target does not exist.
 */
export async function existingInsideRoot(
	root: string,
	path?: string,
): Promise<string | null> {
	const target = insideRoot(root, path);
	if (!target) return null;
	try {
		const [real, realRoot] = await Promise.all([
			realpath(target),
			realpath(root),
		]);
		return real === realRoot || real.startsWith(realRoot + sep) ? target : null;
	} catch {
		return null;
	}
}

/** The command and arguments that open `target`: an app's own, or the system's default. */
export function editorCommand(
	editor: FolderAppId | "system",
	target: string,
	line: number | undefined,
	opts: { platform: NodeJS.Platform; command?: string },
): [string, string[]] {
	if (editor !== "system") {
		if (!opts.command) throw new Error(`${editor} is not installed`);
		return [opts.command, APPS[editor].args(target, line)];
	}
	if (opts.platform === "win32") return ["explorer.exe", [target]];
	if (opts.platform === "darwin") return ["open", [target]];
	return ["xdg-open", [target]];
}

/** Starts the app detached; true once it spawned. `shown` is for a terminal, whose window `spawnProgram` would hide. */
export function launch(
	command: string,
	args: string[],
	shown = false,
): Promise<boolean> {
	return new Promise((done) => {
		try {
			const child = (shown ? spawn : spawnProgram)(command, args, {
				env: personEnv(),
				detached: true,
				stdio: "ignore",
			});
			child.once("error", () => done(false));
			child.once("spawn", () => {
				child.unref();
				done(true);
			});
		} catch {
			done(false);
		}
	});
}

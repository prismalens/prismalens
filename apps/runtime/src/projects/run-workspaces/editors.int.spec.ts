// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { join, resolve } from "node:path";
import { AgentHostError } from "@prismalens/agent-host";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 1425 ms; 3x, rounded up to the second, at least 5 s (#1154)

const spawned: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
let fail = false;
let throwUnsafe = false;
vi.mock("@prismalens/agent-host/spawn", () => ({
	spawnProgram: (cmd: string, args: string[], opts: Record<string, unknown>) => {
		spawned.push({ cmd, args, opts });
		if (throwUnsafe)
			throw new AgentHostError("unsafe-shim-path", `${cmd} has ^ or % in its path`);
		const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
		queueMicrotask(() =>
			fail ? child.emit("error", new Error("ENOENT")) : child.emit("spawn"),
		);
		return child;
	},
}));

/** A path Windows lists but can't follow, as a Store app's alias on PATH is. */
const alias = vi.hoisted(() => ({ path: "", link: true }));
vi.mock("node:fs", async (original) => {
	const real = await original<typeof import("node:fs")>();
	return {
		...real,
		statSync: ((path, options) => {
			if (path === alias.path)
				throw Object.assign(new Error("denied"), { code: "EACCES" });
			return real.statSync(path, options);
		}) as typeof real.statSync,
		lstatSync: ((path, options) =>
			path === alias.path
				? { isSymbolicLink: () => alias.link }
				: real.lstatSync(path, options)) as typeof real.lstatSync,
	};
});

const { detectEditors, editorCommand, findOnPath, insideRoot, launch } = await import(
	"./editors.js"
);

beforeEach(() => {
	spawned.length = 0;
	fail = false;
	throwUnsafe = false;
});

describe("editor argument arrays (#1024 decision 7)", () => {
	const file = "/w/repo/src/a.ts";
	it.each([
		["vscode", ["--goto", `${file}:12`]],
		["cursor", ["--goto", `${file}:12`]],
		["zed", [`${file}:12`]],
		["jetbrains", ["--line", "12", file]],
		["sublime", [`${file}:12`]],
	] as const)("opens %s at a line", (id, args) => {
		expect(editorCommand(id, file, 12, { platform: "linux", command: "/bin/x" })).toEqual([
			"/bin/x",
			args,
		]);
	});

	it("opens a folder with no line flag", () => {
		expect(editorCommand("vscode", "/w/repo", undefined, { platform: "linux", command: "code" })[1]).toEqual(["/w/repo"]);
		expect(editorCommand("jetbrains", "/w/repo", undefined, { platform: "linux", command: "idea" })[1]).toEqual(["/w/repo"]);
	});

	it.each([
		["win32", "explorer.exe"],
		["darwin", "open"],
		["linux", "xdg-open"],
	] as const)("uses the system default on %s", (platform, cmd) => {
		expect(editorCommand("system", file, 3, { platform })).toEqual([cmd, [file]]);
	});

	it("refuses an editor it did not find", () => {
		expect(() => editorCommand("zed", file, 1, { platform: "linux" })).toThrow(/not installed/);
	});
});

describe("finding editors on PATH", () => {
	it("tries each PATHEXT extension on Windows", () => {
		const have = new Set([join("C:\\bin", "code.CMD"), join("C:\\tools", "subl.EXE")]);
		const env = { platform: "win32" as const, PATH: "C:\\bin;C:\\tools", PATHEXT: ".EXE;.CMD" };
		expect(findOnPath("code", env, (p) => have.has(p))).toBe(join("C:\\bin", "code.CMD"));
		expect(detectEditors(env, (p) => have.has(p)).map((e) => e.id)).toEqual([
			"vscode",
			"sublime",
		]);
	});

	it("reads a POSIX PATH with no extensions, first editor binary winning", () => {
		const have = new Set([join("/usr/bin", "zeditor"), join("/opt/bin", "webstorm")]);
		const env = { platform: "linux" as const, PATH: "/usr/bin:/opt/bin" };
		expect(detectEditors(env, (p) => have.has(p))).toEqual([
			{ id: "zed", label: "Zed", kind: "editor", command: join("/usr/bin", "zeditor") },
			{ id: "jetbrains", label: "JetBrains", kind: "editor", command: join("/opt/bin", "webstorm") },
		]);
		expect(findOnPath("code", { platform: "darwin" }, () => true)).toBeNull();
	});

	it("reads the real PATH without throwing", () => {
		expect(Array.isArray(detectEditors())).toBe(true);
	});
});

describe("finding the apps on each system", () => {
	const EDITORS = ["vscode", "cursor", "zed", "jetbrains", "sublime"];

	it.each([
		["win32", ["windows-terminal", "git-bash"]],
		["darwin", ["macos-terminal", "iterm2"]],
		["linux", ["gnome-terminal", "konsole"]],
	] as const)("lists the editors, then %s's own terminals and no other system's", (platform, terminals) => {
		const found = detectEditors({ platform, PATH: "/bin", PATHEXT: ".EXE" }, () => true);
		expect(found.map((a) => [a.id, a.kind])).toEqual([
			...EDITORS.map((id) => [id, "editor"]),
			...terminals.map((id) => [id, "terminal"]),
		]);
	});

	const only = (platform: NodeJS.Platform, ...have: string[]) => {
		const env = { platform, PATH: platform === "win32" ? "/g/cmd;/w" : "/bin", PATHEXT: ".EXE" };
		return detectEditors(env, (p) => have.includes(p)).map((a) => [a.id, a.label, a.command]);
	};

	it("finds Windows Terminal by wt on PATH", () => {
		expect(only("win32", join("/w", "wt.EXE"))).toEqual([
			["windows-terminal", "Windows Terminal", join("/w", "wt.EXE")],
		]);
	});

	it.each([
		["cmd", join("/g", "cmd")],
		["mingw64/bin", join("/g", "mingw64", "bin")],
	])("finds Git Bash beside the git in Git's %s folder", (_name, dir) => {
		const git = join(dir, "git.EXE");
		const bash = join("/g", "git-bash.exe");
		const env = { platform: "win32" as const, PATH: dir, PATHEXT: ".EXE" };
		expect(detectEditors(env, (p) => p === git || p === bash)).toEqual([
			{ id: "git-bash", label: "Git Bash", kind: "terminal", command: bash },
		]);
	});

	it("offers no Git Bash where git has none beside it, or there is no git", () => {
		expect(only("win32", join("/g/cmd", "git.EXE"))).toEqual([]);
		expect(only("win32", join("/g", "git-bash.exe"))).toEqual([]);
	});

	it("always has Terminal on macOS, and iTerm2 only when it is installed", () => {
		expect(only("darwin")).toEqual([["macos-terminal", "Terminal", "open"]]);
		expect(only("darwin", "/Applications/iTerm.app/Contents/MacOS/iTerm2")).toEqual([
			["macos-terminal", "Terminal", "open"],
			["iterm2", "iTerm2", "open"],
		]);
	});

	it.each([
		["gnome-terminal", "GNOME Terminal"],
		["konsole", "Konsole"],
	])("finds %s on a Linux PATH", (bin, label) => {
		expect(only("linux", join("/bin", bin))).toEqual([[bin, label, join("/bin", bin)]]);
	});

	it.each([
		["windows-terminal", "C:\\a;b\\c", ["-d", "C:\\a\\;b\\c"]],
		["git-bash", "C:\\a b", ["--cd=C:\\a b"]],
		["macos-terminal", "/w/a b", ["-a", "Terminal", "/w/a b"]],
		["iterm2", "/w/a b", ["-a", "iTerm", "/w/a b"]],
		["gnome-terminal", "/w/a;b", ["--working-directory=/w/a;b"]],
		["konsole", "/w/a;b", ["--workdir", "/w/a;b"]],
	] as const)("starts %s in the folder", (id, target, args) => {
		expect(editorCommand(id, target, undefined, { platform: "linux", command: "t" })).toEqual(["t", args]);
	});

	it("keeps an app on PATH that can't be followed, when it is a link", () => {
		alias.path = join("/store", "wt.EXE");
		const env = { platform: "win32" as const, PATH: "/store", PATHEXT: ".EXE" };
		alias.link = true;
		expect(findOnPath("wt", env)).toBe(alias.path);
		alias.link = false;
		expect(findOnPath("wt", env)).toBeNull();
		alias.path = "";
	});
});

describe("paths stay in the workspace", () => {
	it("keeps a relative path inside and refuses one that leaves", () => {
		expect(insideRoot("/w/repo", "src/a.ts")).toBe(resolve("/w/repo", "src/a.ts"));
		expect(insideRoot("/w/repo")).toBe(resolve("/w/repo"));
		expect(insideRoot("/w/repo", "../other/a.ts")).toBeNull();
		expect(insideRoot("/w/repo", resolve("/etc/passwd"))).toBeNull();
	});
});

describe("launch", () => {
	it("spawns detached with an argument array and no shell", async () => {
		expect(await launch("code", ["--goto", "a b.ts:3"])).toBe(true);
		expect(spawned[0]).toMatchObject({
			cmd: "code",
			args: ["--goto", "a b.ts:3"],
			opts: { detached: true, stdio: "ignore" },
		});
		expect(spawned[0]?.opts.shell).toBeUndefined();
	});

	it("starts a terminal outside spawnProgram, which would hide its window", async () => {
		expect(await launch(process.execPath, ["-e", ""], true)).toBe(true);
		expect(spawned).toEqual([]);
	});

	it("reports a spawn that failed", async () => {
		fail = true;
		expect(await launch("nope", [])).toBe(false);
	});

	it("resolves false, without throwing, when the program sits in an unsafe shim path", async () => {
		throwUnsafe = true;
		expect(await launch(String.raw`C:\a^b\code.cmd`, ["x"])).toBe(false);
		expect(spawned.map((s) => s.cmd)).toEqual(["C:\\a^b\\code.cmd"]);
	});
});

describe("RunWorkspacesService.openInEditor", async () => {
	const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { RunWorkspacesService } = await import("./run-workspaces.service.js");
	const cwd = mkdtempSync(join(tmpdir(), "pl-editor-"));
	writeFileSync(join(cwd, "a.ts"), "x\n");
	const RUN = "11111111-1111-4111-8111-111111111111";
	const svc = (workspace: unknown, editor = "system") =>
		new RunWorkspacesService({
			thread: {
				findUnique: async ({ where }: { where: { id: string } }) =>
					where.id === RUN
						? { workspace: workspace ? JSON.stringify(workspace) : null }
						: null,
			},
			setting: {
				findUnique: async () => ({ value: JSON.stringify({ prStatus: true, editor }) }),
			},
		} as never);
	const ws = { layout: "folder", cwd, repos: [] };
	afterAll(() => rmSync(cwd, { recursive: true, force: true }));

	it("opens a file in the workspace with the setting's editor", async () => {
		expect(await svc(ws).openInEditor({ id: RUN, path: "a.ts", line: 2 })).toEqual({
			opened: true,
			editor: "system",
		});
		expect(spawned.at(-1)?.args).toEqual([join(cwd, "a.ts")]);
	});

	it("opens a file of one of several checkouts by its folder's name", async () => {
		const other = mkdtempSync(join(tmpdir(), "pl-editor-web-"));
		try {
			writeFileSync(join(other, "b.ts"), "x\n");
			const repo = (name: string, dir: string) => ({
				name,
				dir,
				sourceKind: "folder",
				url: dir,
				subPath: null,
				connectionId: null,
				head: "a".repeat(40),
				branch: "main",
			});
			const two = {
				layout: "in_place",
				cwd,
				repos: [repo("api", cwd), repo("web", other)],
			};
			await svc(two).openInEditor({ id: RUN, path: "b.ts", root: "web" });
			expect(spawned.at(-1)?.args).toEqual([join(other, "b.ts")]);
			await expect(
				svc(two).openInEditor({ id: RUN, path: "b.ts", root: "api" }),
			).rejects.toThrow(/No such file/);
			await expect(
				svc(two).openInEditor({ id: RUN, path: "b.ts", root: "none" }),
			).rejects.toThrow(/No such file/);
		} finally {
			rmSync(other, { recursive: true, force: true });
		}
	});

	it("refuses a path outside it, a missing file, no workspace and an editor not installed", async () => {
		await expect(svc(ws).openInEditor({ id: RUN, path: "../x" })).rejects.toThrow(
			/No such file/,
		);
		await expect(svc(ws).openInEditor({ id: RUN, path: "nope.ts" })).rejects.toThrow(
			/No such file/,
		);
		await expect(svc(null).openInEditor({ id: RUN })).rejects.toThrow(/no workspace/);
		await expect(
			svc(ws).openInEditor({ id: "22222222-2222-4222-8222-222222222222" }),
		).rejects.toThrow(/no workspace/);
		if (!detectEditors().some((e) => e.id === "zed"))
			await expect(svc(ws, "zed").openInEditor({ id: RUN })).rejects.toThrow(
				/not installed/,
			);
	});

	it("never opens a file a junction or link inside the workspace points outside it", async () => {
		const { mkdirSync, symlinkSync } = await import("node:fs");
		const outside = mkdtempSync(join(tmpdir(), "pl-editor-out-"));
		try {
			mkdirSync(join(outside, "d"));
			writeFileSync(join(outside, "d", "secret.txt"), "x\n");
			// A junction needs no privilege on Windows; a failure here is a broken fixture.
			symlinkSync(join(outside, "d"), join(cwd, "escape"), "junction");
			const before = spawned.length;
			await expect(
				svc(ws).openInEditor({ id: RUN, path: "escape/secret.txt" }),
			).rejects.toThrow(/No such file/);
			await expect(svc(ws).openInEditor({ id: RUN, path: "escape" })).rejects.toThrow(
				/No such file/,
			);
			expect(spawned.length).toBe(before);
		} finally {
			rmSync(join(cwd, "escape"), { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("says when the editor did not start", async () => {
		fail = true;
		expect((await svc(ws).openInEditor({ id: RUN })).opened).toBe(false);
	});
});

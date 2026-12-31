// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	opensPullRequest,
	type ReviewedAction,
	reviewedByRules,
	type ThreadFolder,
} from "./auto-review.js";
import { threadFolder } from "./thread-folder.js";

const SCRIPTS = ["test", "build", "lint", "typecheck", "test:unit", "dev", "release"];

/** A folder on a fake disk: `links` maps a path to where it leads (null: a broken link). */
function fakeFolder(o: {
	platform: NodeJS.Platform;
	root: string;
	cwd?: string;
	sep: string;
	links?: Record<string, string | null>;
	scripts?: readonly string[] | null;
	/** Repositories inside the root's own. */
	nested?: readonly string[];
	repos?: readonly string[];
}): ThreadFolder {
	const links = o.links ?? {};
	return {
		roots: [o.root],
		cwd: o.cwd ?? o.root,
		platform: o.platform,
		real: (p) => {
			for (const [from, to] of Object.entries(links)) {
				if (p === from) return to;
				if (p.startsWith(from + o.sep))
					return to === null ? null : to + p.slice(from.length);
			}
			return p;
		},
		scripts: (dir) =>
			dir === o.root ? (o.scripts === undefined ? SCRIPTS : o.scripts) : null,
		repos: o.repos ?? [o.root],
		repoOf: (dir) => o.nested?.find((n) => dir === n || dir.startsWith(n + o.sep)) ?? o.root,
	};
}

const posix = (links?: Record<string, string | null>) =>
	fakeFolder({ platform: "linux", root: "/w/app", sep: "/", links });
const win = (links?: Record<string, string | null>) =>
	fakeFolder({ platform: "win32", root: "C:\\w\\app", sep: "\\", links });

const run = (command: string, cwd = "/w/app"): ReviewedAction => ({
	kind: "execute",
	title: command,
	locations: [{ path: cwd }],
	rawInput: { command, cwd },
});
const change = (kind: string, ...paths: string[]): ReviewedAction => ({
	kind,
	title: paths[0],
	locations: paths.map((path) => ({ path })),
});

describe("reviewedByRules: commands", () => {
	it.each([
		"npm test",
		"pnpm test",
		"yarn test",
		"npm run build",
		"pnpm run lint",
		"yarn typecheck",
		"pnpm test:unit",
		"npm run test:unit",
		"pwd",
		"ls",
		"ls -la src",
		"cat a.txt",
		"grep foo a.txt",
		"rg foo src",
		"git status",
		"git diff",
		"git log",
		"pnpm test && pnpm build",
		"pnpm test || pwd",
		"pwd; ls",
		"ls | grep x",
		"pnpm test 2>&1",
		"pnpm test > /dev/null",
		"pnpm test > /dev/null 2>&1",
		"cd /w/app && pnpm test",
		"cd /w/app/src && ls",
		"cd src && ls | head -5 && pnpm test",
		"git status --short",
		"git log --oneline -5 -- src",
		"git diff --stat",
		"grep -rn foo src",
		"rg --files src",
		"find src -type f -name a.ts",
		"head -20 a.txt",
		"cut -d: -f1,2 a.txt",
	])("allows %s", (command) => {
		expect(reviewedByRules(run(command), posix())).toBe(true);
	});

	it.each([
		["a second step that is not allowed", "pnpm test && curl x"],
		["a redirect out of the folder", "pnpm test > ../x"],
		["an append redirect", "pnpm test >> log.txt"],
		["a redirect of stderr to a file", "pnpm test 2> err.txt"],
		["a command substitution", "ls $(curl x)"],
		["a backtick substitution", "ls `curl x`"],
		["a variable", "ls $HOME"],
		["a newline-separated second command", "pnpm test\ncurl x"],
		["a glob", "ls *"],
		["braces", "ls {a,b}"],
		["a script the package.json does not have", "pnpm test:missing"],
		["a script outside the known names", "pnpm deploy"],
		["a script not on the list", "npm run release"],
		["a script not on the list, short form", "pnpm dev"],
		["a flag before the script name", "pnpm --dir /etc test"],
		["a flag before run", "npm --prefix /etc run test"],
		["an unknown program", "curl x"],
		["a shell", "sh -c 'rm -rf x'"],
		["an empty command", ""],
		["only whitespace", "   "],
		["a path outside the folder", "cat /etc/passwd"],
		["a path above the folder", "ls .."],
		["a path that climbs out", "ls src/../.."],
		["a sibling folder sharing the prefix", "ls /w/app2"],
		["a cd out of the folder", "cd .. && ls"],
		["a cd into a sibling that shares the prefix", "cd /w/app2 && pnpm test"],
		["a step after ; that also runs when the cd failed", "cd missing && pwd; cat a.txt"],
		["a step after || that runs when the cd failed", "cd missing && pwd || cat a.txt"],
		["an option ls is not known by", "ls --not-a-real-option"],
		["a letter cat is not known by", "cat -Z a.txt"],
		["a search option grep is not known by", "grep --not-a-real-option x a.txt"],
		["a test find is not known by", "find . -not-a-real-test"],
		["an option git status is not known by", "git status --not-a-real-option"],
		["an option git log is not known by", "git log --not-a-real-option"],
		["find with -delete", "find . -delete"],
		["sort writing its output with -o", "sort -o x y"],
		["grep with a path outside after -e", "grep -e a /etc/passwd"],
		["grep with a path outside after --", "grep -- -x /etc/passwd"],
		["rg running a preprocessor", "rg --pre sh a"],
		["rg following links", "rg -L x"],
		["rg reading an ignore file outside", "rg --ignore-file /etc/x x"],
		["rg running a decompressor", "rg -z x"],
		["grep following links", "grep -R x ."],
		["git diff writing to a file", "git diff --output=x"],
		["git push", "git push"],
		["rm -rf ..", "rm -rf .."],
	])("sends %s to the person: %s", (_why, command) => {
		expect(reviewedByRules(run(command), posix())).toBe(false);
	});

	it("sends a command with no command text to the person", () => {
		expect(reviewedByRules({ kind: "execute", rawInput: {} }, posix())).toBe(false);
	});

	it("sends a test script to the person when there is no package.json", () => {
		expect(reviewedByRules(run("pnpm test"), fakeFolder({ platform: "linux", root: "/w/app", sep: "/", scripts: null }))).toBe(false);
	});

	it("stops at the nearest package.json, so one with no scripts hides the test script above it", () => {
		const scripts = (dir: string) => ({ "/w/app/pkg": [], "/w/app": ["test"] })[dir] ?? null;
		expect(reviewedByRules(run("pnpm test", "/w/app/pkg"), { ...posix(), scripts })).toBe(false);
		expect(reviewedByRules(run("pnpm test", "/w/app/other"), { ...posix(), scripts })).toBe(true);
	});

	it("sends pnpm test to the person when the package.json lacks a test script", () => {
		expect(reviewedByRules(run("pnpm test"), fakeFolder({ platform: "linux", root: "/w/app", sep: "/", scripts: ["build"] }))).toBe(false);
	});

	it("sends a command shown at a folder outside to the person", () => {
		const action = { kind: "execute", locations: [{ path: "/etc" }], rawInput: { command: "cat passwd" } };
		expect(reviewedByRules(action, posix())).toBe(false);
	});

	it("sends a command started outside the folder to the person", () => {
		const from = (cwd: string): ReviewedAction => ({ kind: "execute", locations: [{ path: "/w/app" }], rawInput: { command: "pwd", cwd } });
		expect(reviewedByRules(from("/etc"), posix())).toBe(false);
		expect(reviewedByRules(from("/w/app"), posix())).toBe(true);
	});

	it("allows a cat of a file that resolves inside the folder", () => {
		expect(reviewedByRules(run("cat a.txt"), posix({ "/w/app/a.txt": "/w/app/real.txt" }))).toBe(true);
	});

	it("sends a cat of a file that is a link out of the folder to the person", () => {
		expect(reviewedByRules(run("cat a.txt"), posix({ "/w/app/a.txt": "/etc/passwd" }))).toBe(false);
	});
});

describe("reviewedByRules: file changes", () => {
	it.each([
		["edit", ["/w/app/a.txt"]],
		["edit", ["/w/app/src/new/dir/a.txt"]],
		["delete", ["/w/app/a.txt"]],
		["move", ["/w/app/a.txt", "/w/app/b.txt"]],
	])("allows a %s of %j inside the folder", (kind, paths) => {
		expect(reviewedByRules(change(kind, ...paths), posix())).toBe(true);
	});

	it("allows the shape OpenCode 2.5.1 records for an edit", () => {
		const action: ReviewedAction = {
			kind: "edit",
			title: "a.txt",
			locations: [{ path: "/w/app/a.txt" }],
			rawInput: { path: "a.txt", oldString: "a", newString: "b" },
		};
		expect(reviewedByRules(action, posix())).toBe(true);
	});

	it("allows an edit named by a diff in its content", () => {
		const action: ReviewedAction = { kind: "edit", content: [{ path: "/w/app/a.txt" }] };
		expect(reviewedByRules(action, posix())).toBe(true);
	});

	it.each([
		["a path outside the folder", change("edit", "/etc/passwd")],
		["one path inside and one outside", change("edit", "/w/app/a.txt", "/etc/passwd")],
		["a move out of the folder", change("move", "/w/app/a.txt", "/tmp/a.txt")],
		["a delete of the folder itself", change("delete", "/w/app")],
		["a delete of the folder with a trailing slash", change("delete", "/w/app/")],
		["a path that climbs out", change("edit", "/w/app/../x.txt")],
		["a sibling folder sharing the prefix", change("edit", "/w/app2/a.txt")],
		["a hook in .git", change("edit", "/w/app/.git/hooks/pre-commit")],
		["the .git config", change("edit", "/w/app/.git/config")],
		["a .git file", change("edit", "/w/app/.git")],
		["a .env", change("edit", "/w/app/.env")],
		["a nested .env.local", change("edit", "/w/app/sub/.env.local")],
		["a .pem key", change("edit", "/w/app/certs/server.pem")],
		["no path", { kind: "edit", title: "a.txt" } as ReviewedAction],
		["an empty path", change("edit", "")],
		["a read kind that names a command", { kind: "read", rawInput: { command: "rm -rf x" } } as ReviewedAction],
		["a call of another kind", { kind: "other", title: "Write", locations: [{ path: "/w/app/a.txt" }] } as ReviewedAction],
		["no kind", { title: "a.txt", locations: [{ path: "/w/app/a.txt" }] } as ReviewedAction],
		[
			"a diff in its content that names an outside file",
			{ kind: "edit", locations: [{ path: "/w/app/a.txt" }], content: [{ path: "/etc/cron.d/x" }] } as ReviewedAction,
		],
		...["to", "from", "dest"].map((key): [string, ReviewedAction] => [
			`an outside path under "${key}"`,
			{ kind: "edit", locations: [{ path: "/w/app/a.txt" }], rawInput: { [key]: "/etc/x" } },
		]),
		[
			"a unified diff naming an outside file",
			{ kind: "edit", locations: [{ path: "/w/app/a.txt" }], rawInput: { diff: "--- /dev/null\n+++ /etc/x\n@@ -0,0 +1 @@\n+b\n" } },
		],
		["a location that is null", { kind: "edit", locations: [{ path: "/w/app/a.txt" }, null] } as unknown as ReviewedAction],
		["a location whose path is a number", { kind: "edit", locations: [{ path: "/w/app/a.txt" }, { path: 5 }] } as unknown as ReviewedAction],
		["a stored git sign-in", change("edit", "/w/app/.git-credentials")],
		["a secrets file", change("edit", "/w/app/secrets.yml")],
		[
			"a patch string naming an outside file",
			{
				kind: "edit",
				locations: [{ path: "/w/app/a.txt" }],
				rawInput: { patch: "*** Begin Patch\n*** Update File: /etc/passwd\n@@\n-a\n+b\n*** End Patch" },
			} as ReviewedAction,
		],
		[
			"a patch string with a climbing relative path",
			{
				kind: "edit",
				locations: [{ path: "/w/app/a.txt" }],
				rawInput: { patch: "*** Begin Patch\n*** Add File: ../x.txt\n+b\n*** End Patch" },
			} as ReviewedAction,
		],
	])("sends %s to the person", (_why, action) => {
		expect(reviewedByRules(action, posix())).toBe(false);
	});

	it("reads an edit's relative cwd from the thread's folder", () => {
		const edit = (path: string): ReviewedAction => ({ kind: "edit", rawInput: { path, cwd: "src" } });
		expect(reviewedByRules(edit("../a.txt"), posix())).toBe(true);
		expect(reviewedByRules(edit("../../a.txt"), posix())).toBe(false);
	});

	it("sends an edit through a link that leaves the folder to the person", () => {
		expect(reviewedByRules(change("edit", "/w/app/out/x.txt"), posix({ "/w/app/out": "/etc" }))).toBe(false);
	});

	it("sends an edit of a broken link to the person", () => {
		expect(reviewedByRules(change("edit", "/w/app/dead"), posix({ "/w/app/dead": null }))).toBe(false);
	});

	it("allows an edit through a link that stays inside the folder", () => {
		expect(reviewedByRules(change("edit", "/w/app/lnk/x.txt"), posix({ "/w/app/lnk": "/w/app/src" }))).toBe(true);
	});
});

describe("reviewedByRules: Windows paths", () => {
	it("allows an edit inside the folder", () => {
		expect(reviewedByRules(change("edit", "C:\\w\\app\\src\\a.txt"), win())).toBe(true);
	});

	it("allows an edit whose drive letter and folder names differ in case", () => {
		expect(reviewedByRules(change("edit", "c:\\W\\APP\\a.txt"), win())).toBe(true);
	});

	it("sends an edit that climbs out with ..\\ to the person", () => {
		expect(reviewedByRules(change("edit", "C:\\w\\app\\..\\x.txt"), win())).toBe(false);
	});

	it("sends a relative edit that climbs out with ..\\ to the person", () => {
		const action: ReviewedAction = { kind: "edit", locations: [{ path: "..\\x.txt" }], rawInput: { path: "..\\x.txt" } };
		expect(reviewedByRules(action, win())).toBe(false);
	});

	it("sends an edit on another drive to the person", () => {
		expect(reviewedByRules(change("edit", "D:\\w\\app\\a.txt"), win())).toBe(false);
	});

	it("sends a sibling folder sharing the prefix to the person", () => {
		expect(reviewedByRules(change("edit", "C:\\w\\app2\\a.txt"), win())).toBe(false);
	});

	it("sends a hook in .GIT, whatever the case, to the person", () => {
		expect(reviewedByRules(change("edit", "C:\\w\\app\\.GIT\\hooks\\pre-commit"), win())).toBe(false);
	});

	it("allows pnpm test started in the folder", () => {
		const action: ReviewedAction = { kind: "execute", rawInput: { command: "pnpm test", cwd: "C:\\w\\app" }, locations: [{ path: "C:\\w\\app" }] };
		expect(reviewedByRules(action, win())).toBe(true);
	});
});

describe("threadFolder on the real disk", () => {
	let base: string;
	let root: string;
	let outside: string;

	beforeEach(() => {
		base = mkdtempSync(join(tmpdir(), "pl-folder-"));
		root = join(base, "app");
		outside = join(base, "outside");
		mkdirSync(root);
		mkdirSync(outside);
		writeFileSync(join(outside, "secret.txt"), "s");
		writeFileSync(join(root, "a.txt"), "a");
		// A junction needs no privilege on Windows; elsewhere the type is ignored.
		symlinkSync(outside, join(root, "out"), "junction");
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	it("refuses an edit of an existing file through a directory link out of the folder", () => {
		expect(reviewedByRules(change("edit", join(root, "out", "secret.txt")), threadFolder(root))).toBe(false);
	});

	it("refuses a new file created through a directory link out of the folder", () => {
		expect(reviewedByRules(change("edit", join(root, "out", "new.txt")), threadFolder(root))).toBe(false);
	});

	it("refuses a delete of the link's target directory contents through the link", () => {
		expect(reviewedByRules(change("delete", join(root, "out", "secret.txt")), threadFolder(root))).toBe(false);
	});

	it("refuses cat through the directory link", () => {
		const action = run(`cat out/secret.txt`, root);
		expect(reviewedByRules(action, threadFolder(root))).toBe(false);
	});

	it("allows an edit of a file in the folder", () => {
		expect(reviewedByRules(change("edit", join(root, "a.txt")), threadFolder(root))).toBe(true);
	});

	it("allows a new file in a new directory of the folder", () => {
		expect(reviewedByRules(change("edit", join(root, "src", "deep", "n.txt")), threadFolder(root))).toBe(true);
	});

	it("refuses an edit of a broken link", () => {
		const gone = join(base, "gone");
		mkdirSync(gone);
		symlinkSync(gone, join(root, "dead"), "junction");
		rmSync(gone, { recursive: true });
		expect(reviewedByRules(change("edit", join(root, "dead", "x.txt")), threadFolder(root))).toBe(false);
	});

	it("reads the script names of the package.json in the folder, and null when there is none", () => {
		const f = threadFolder(root);
		expect(f.scripts(root)).toBeNull();
		writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "x", build: "y" } }));
		expect(f.scripts(root)).toEqual(["test", "build"]);
	});

	it("reads no scripts from a package.json that does not parse", () => {
		writeFileSync(join(root, "package.json"), "{ nope");
		expect(threadFolder(root).scripts(root)).toEqual([]);
	});

	it.skipIf(process.platform === "win32")("reads no scripts from a package.json that is a pipe, without waiting for a writer (Windows has no such file)", () => {
		execFileSync("mkfifo", [join(root, "package.json")]);
		expect(threadFolder(root).scripts(root)).toEqual([]);
	});

	it("allows pnpm test where the folder's package.json has a test script", () => {
		writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));
		expect(reviewedByRules(run("pnpm test", root), threadFolder(root))).toBe(true);
	});

	it("finds the repository of a folder from its own .git, a folder or a submodule's file, and none above them all", () => {
		const f = threadFolder(root);
		mkdirSync(join(root, "vendor", "lib", "src"), { recursive: true });
		expect(f.repoOf(root)).toBeNull();
		mkdirSync(join(root, ".git"));
		writeFileSync(join(root, "vendor", "lib", ".git"), "gitdir: ../../.git/modules/lib");
		expect([root, join(root, "vendor"), join(root, "vendor", "lib", "src")].map(f.repoOf)).toEqual([
			root,
			root,
			join(root, "vendor", "lib"),
		]);
	});

	it("returns a missing path as it is and resolves a present one", () => {
		const f = threadFolder(root);
		expect(f.real(join(root, "missing.txt"))).toBe(join(root, "missing.txt"));
		expect(f.real(join(root, "out"))).toBe(realpathSync.native(outside));
		expect(f.roots).toEqual([root]);
		expect(f.cwd).toBe(root);
	});
});

describe("opensPullRequest", () => {
	const words = (command: string[]): ReviewedAction => ({ kind: "execute", rawInput: { command, cwd: "/w/app" } });

	it.each([
		["a line", run('gh pr create --head feat --title "Fix the pool" --body "Why"')],
		["a line that goes to a folder of the project first", run("cd api && gh pr create --head feat --fill")],
		["a body file in the folder", run("gh pr create --head feat -t Fix -F notes/pr.md")],
		["words", words(["gh", "pr", "create", "--head", "feat", "--fill"])],
		["a shell given one line", words(["/bin/bash", "-lc", 'gh pr create --head feat --title "feat(db): pool" --draft'])],
	])("passes %s", (_name, action) => {
		expect(opensPullRequest(action, posix())).toBe(true);
	});

	it.each([
		["a possible implicit push", run("gh pr create --fill")],
		["a push before it", run("git push && gh pr create --head feat --fill")],
		["a command after it", run("gh pr create --head feat --fill && rm -rf build")],
		["another repository", run("gh pr create --head feat --fill --repo other/app")],
		["a merge", run("gh pr merge 7")],
		["a folder outside the project", run("cd .. && gh pr create --head feat --fill")],
		["a start outside the project", run("gh pr create --head feat --fill", "/w")],
		["a body file outside the project", run("gh pr create --head feat -t Fix -F ../notes.md")],
		["a body file outside the folder it goes to", run("cd api && gh pr create --head feat -t Fix -F ../../notes.md")],
		["a credential file as its body", run("gh pr create --head feat -t Fix -F .env")],
		["an environment of its own", { ...run("gh pr create --head feat --fill"), rawInput: { command: "gh pr create --head feat --fill", env: { GH_REPO: "other/app" } } }],
		["words a shell would read as its own", words(["gh", "pr", "create", "--head", "feat", "--title", "a; rm -rf build"])],
		["a shell given more than one line", words(["bash", "-c", "gh pr create --head feat --fill", "x"])],
		["an edit", { kind: "edit", rawInput: { path: "a.txt" } }],
	])("leaves %s to the person", (_name, action) => {
		expect(opensPullRequest(action, posix())).toBe(false);
	});

	describe("with another repository inside the thread's folder", () => {
		const at = (o: Partial<Parameters<typeof fakeFolder>[0]> = {}) =>
			fakeFolder({ platform: "linux", root: "/w/app", sep: "/", nested: ["/w/app/vendor/lib"], ...o });

		it.each([
			["going to it", run("cd vendor/lib && gh pr create --head feat --fill")],
			["going to a folder in it", run("cd vendor/lib/src && gh pr create --head feat --fill")],
			["starting in it", run("gh pr create --head feat --fill", "/w/app/vendor/lib")],
		])("leaves %s to the person", (_name, action) => {
			expect(opensPullRequest(action, at())).toBe(false);
		});

		it("leaves a link that leads to it to the person", () => {
			const folder = at({ links: { "/w/app/lib": "/w/app/vendor/lib" } });
			expect(opensPullRequest(run("cd lib && gh pr create --head feat --fill"), folder)).toBe(false);
		});

		it("passes a folder beside it, and the repository itself when it is one of the thread's own", () => {
			expect(opensPullRequest(run("cd vendor && gh pr create --head feat --fill"), at())).toBe(true);
			const several = at({ repos: ["/w/app", "/w/app/vendor/lib"] });
			expect(opensPullRequest(run("cd vendor/lib && gh pr create --head feat --fill"), several)).toBe(true);
		});
	});

	it("follows a body file's link out of the project", () => {
		const action = run("gh pr create --head feat -t Fix -F notes.md");
		expect(opensPullRequest(action, posix({ "/w/app/notes.md": "/etc/passwd" }))).toBe(false);
	});
});

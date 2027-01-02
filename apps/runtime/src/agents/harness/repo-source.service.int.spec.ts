// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../../host/logger/index.js";
import {
	type GitHttpServer,
	startGitHttpServer,
} from "./__fixtures__/git-http-server.js";
import { GitCredential } from "./git-credential.js";
import { gitEnv } from "./git-env.js";
import { GitFailure, scrubGitStderr } from "./git-failure.js";
import {
	classifySource,
	displayNameFor,
	mirrorPathFor,
	NoHeadError,
	PlainFolderError,
	tokenUsernameFor,
	RepoSourceService,
} from "./repo-source.service.js";
import {
	bindRun,
	releaseWorktree,
	releaseWorktreesIn,
	setRunWorkspaceSource,
	runWorktreeDir,
	sweepRunWorktrees,
	unbindRun,
	worktreeRoot,
} from "./run-worktree.js";
import { recreateFrom } from "../../threads/dispatch/worktree-gone.js";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";

vi.setConfig({ testTimeout: 62_000 }); // slowest test 20462 ms; 3x, rounded up to the second, at least 5 s (#1154)

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

function git(args: string[], cwd: string): string {
	return execFileSync("git", args, { cwd, env: GIT_ENV }).toString().trim();
}

/** A non-bare repo with one commit on `main`, `name` committed with `content`. */
function initRepo(dir: string, name = "a.txt", content = "v1"): string {
	git(["init", "-q", "-b", "main", dir], tmpdir());
	writeFileSync(join(dir, name), content);
	git(["add", name], dir);
	git(
		["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-m", "init"],
		dir,
	);
	return git(["rev-parse", "HEAD"], dir);
}

/** One more commit where `dir` is, writing `name`. */
function addCommit(dir: string, name: string, content: string): string {
	writeFileSync(join(dir, name), content);
	git(["add", name], dir);
	git(["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-m", name], dir);
	return git(["rev-parse", "HEAD"], dir);
}

/** Runs a git call expected to fail and returns its stderr. */
function gitFails(args: string[], cwd: string): string {
	try {
		execFileSync("git", args, { cwd, env: GIT_ENV, stdio: "pipe" });
	} catch (err) {
		return String((err as { stderr?: Buffer }).stderr ?? "");
	}
	throw new Error(`git ${args.join(" ")} succeeded`);
}

function headOf(dir: string): string {
	return git(["rev-parse", "HEAD"], dir);
}

describe("repo-source.service", () => {
	let workspace: string;
	const dirs: string[] = [];

	function tmp(prefix: string): string {
		const d = mkdtempSync(join(tmpdir(), prefix));
		dirs.push(d);
		return d;
	}

	beforeEach(() => {
		workspace = tmp("w-");
		openTestHome(workspace);
		// Remove unless changed, so a released or swept clean worktree goes (the default keeps it).
		setRunWorkspaceSource({
			global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } }),
			override: () => undefined,
			locations: () => [],
			record: () => {},
		});
	});

	afterEach(() => {
		setRunWorkspaceSource(null);
		vi.unstubAllEnvs();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	describe("classifySource", () => {
		it("classifies an absolute path as a folder, resolved", () => {
			expect(classifySource("/abs/path")).toEqual({
				kind: "folder",
				source: resolve("/abs/path"),
			});
		});

		it("expands ~/ to the home directory as a folder", () => {
			expect(classifySource("~/x")).toEqual({
				kind: "folder",
				source: join(homedir(), "x"),
			});
		});

		it("expands a bare ~ to the home directory", () => {
			expect(classifySource(" ~ ")).toEqual({
				kind: "folder",
				source: resolve(homedir()),
			});
		});

		it("classifies an https URL", () => {
			expect(classifySource("https://github.com/acme/widgets")).toEqual({
				kind: "url",
				source: "https://github.com/acme/widgets",
			});
		});

		it("classifies an ssh:// URL", () => {
			expect(classifySource("ssh://git@example.com/acme/widgets.git")).toEqual(
				{ kind: "url", source: "ssh://git@example.com/acme/widgets.git" },
			);
		});

		it("classifies an scp-style git@host:owner/repo remote", () => {
			expect(classifySource("git@github.com:acme/widgets.git")).toEqual({
				kind: "url",
				source: "git@github.com:acme/widgets.git",
			});
		});

		it("throws on a relative path", () => {
			expect(() => classifySource("relative/path")).toThrow(
				/absolute folder path or a git URL/,
			);
		});

		// URL_LIKE has no file:// alternative; classifySource refuses it (it is
		// neither an absolute path nor URL-like). This is a form limitation, not
		// a bug — do not widen the regex to work around it. `validate`/`snapshot`
		// below exercise file:// directly with `kind: "url"`.
		it("refuses a file:// URL — not accepted by the form", () => {
			expect(() => classifySource("file:///tmp/some-repo.git")).toThrow(
				/absolute folder path or a git URL/,
			);
		});

		it("refuses a leading dash, which git would read as an option", () => {
			expect(() => classifySource("-uevil@host:owner/repo")).toThrow(
				/must not start with '-'/,
			);
		});

		it("refuses credentials in a URL but keeps an ssh username", () => {
			expect(() =>
				classifySource("https://user:tok@github.com/acme/api.git"),
			).toThrow(/must not carry credentials/);
			expect(() => classifySource("https://tok@github.com/acme/api.git")).toThrow(
				/must not carry credentials/,
			);
			expect(classifySource("ssh://git@example.com/acme/api.git").kind).toBe(
				"url",
			);
		});
	});

	describe("classifySource query and fragment (#848)", () => {
		it.each([
			"https://github.com/acme/api.git?token=sentinel",
			"https://github.com/acme/api.git#sentinel",
			"ssh://git@example.com/acme/api.git?x=1",
			"https://host/repo.git#x",
		])("refuses %s", (input) => {
			expect(() => classifySource(input)).toThrow(/query string or fragment/);
		});

		it("refuses an scp remote's query, which would be echoed back as a credential", () => {
			expect(() =>
				classifySource("git@host:acme/api.git?token=sentinel"),
			).toThrow(/query string/);
		});

		it("accepts an scp path's #, a path character", () => {
			const input = "git@example.com:acme/repo#archive.git";
			expect(classifySource(input)).toEqual({ kind: "url", source: input });
		});
	});

	describe("a failed remote (#848)", () => {
		it("puts the URL's query in neither the error nor the log", async () => {
			vi.stubEnv("HOME", tmp("pl-home-"));
			const service = new RepoSourceService();
			const warn = vi
				.spyOn((service as unknown as { logger: Logger }).logger, "warn")
				.mockImplementation(() => {});
			const down = createServer((_req, res) => res.writeHead(500).end());
			await new Promise<void>((ok) => down.listen(0, "127.0.0.1", ok));
			const { port } = down.address() as AddressInfo;
			const source = `http://127.0.0.1:${port}/org/repo.git?api_key=sentinel`;
			const failure = await service
				.validate({ kind: "url", source })
				.catch((err: unknown) => err);
			down.close();
			expect(failure).toBeInstanceOf(GitFailure);
			expect((failure as GitFailure).message).not.toContain("sentinel");
			expect(warn).toHaveBeenCalled();
			const logged = warn.mock.calls.map(([m]) => String(m)).join(" | ");
			expect(logged).toContain(`127.0.0.1:${port}/org/repo`);
			expect(logged).not.toContain("sentinel");
		});
	});

	describe("mirrorPathFor", () => {
		it("gives remotes that differ only by port their own mirror", () => {
			const a = mirrorPathFor("https://git.example:8443/acme/api.git", "/r");
			const b = mirrorPathFor("https://git.example:9443/acme/api.git", "/r");
			expect(a).not.toBe(b);
		});
	});

	describe("displayNameFor", () => {
		it("names a folder by its basename and a URL by owner/repo", () => {
			expect(displayNameFor("folder", "/home/u/code/api")).toBe("api");
			expect(displayNameFor("url", "https://github.com/acme/api.git")).toBe(
				"acme/api",
			);
			expect(displayNameFor("url", "git@github.com:acme/api.git")).toBe(
				"acme/api",
			);
		});
	});

	describe("GitCredential header", () => {
		const token = (host = "github.com") =>
			new GitCredential(
				{ source: "connection", label: "token A", via: "git-host-token" },
				"tok",
				{ host },
			);

		it("carries an https token as a config-env header scoped to its host, never in argv", () => {
			const env = gitEnv({
				...token().envInput("https://github.com/acme/api.git"),
				parent: {},
				wsl: false,
			}) as unknown as Record<string, string>;
			expect(env.GIT_CONFIG_KEY_0).toBe("credential.helper");
			expect(env.GIT_CONFIG_KEY_2).toBe("http.https://github.com/.extraheader");
			expect(env.GIT_CONFIG_VALUE_2).toBe(
				`Authorization: Basic ${Buffer.from("x-access-token:tok").toString("base64")}`,
			);
		});

		it("sends each host's own token username (#634)", () => {
			const header = (source: string) =>
				token(new URL(source).host).authHeader(source);
			const basic = (user: string) =>
				`Authorization: Basic ${Buffer.from(`${user}:tok`).toString("base64")}`;
			expect(header("https://gitlab.com/acme/api.git")).toBe(basic("oauth2"));
			expect(header("https://gitlab.acme.internal/team/api.git")).toBe(basic("oauth2"));
			expect(header("https://bitbucket.org/acme/api.git")).toBe(basic("x-token-auth"));
			expect(header("https://github.com/acme/api.git")).toBe(basic("x-access-token"));
		});

		it("reads only the exact cloud host as GitHub or Bitbucket, and any other host as GitLab", () => {
			expect(tokenUsernameFor("notgithub.com")).toBe("oauth2");
			expect(tokenUsernameFor("bitbucket.org.evil.example")).toBe("oauth2");
			expect(tokenUsernameFor("GitHub.com")).toBe("x-access-token");
			expect(tokenUsernameFor("GitLab.com")).toBe("oauth2");
		});

		it("sends nothing for ssh remotes, another host, or without a token", () => {
			expect(token().authHeader("ssh://git@github.com/acme/api.git")).toBeUndefined();
			expect(token().authHeader("https://gitlab.com/acme/api.git")).toBeUndefined();
			expect(
				new GitCredential({ source: "none", label: "public", via: "none" }).authHeader(
					"https://github.com/acme/api.git",
				),
			).toBeUndefined();
		});

		it("never sends a token over plain http", () => {
			expect(token("git.example").authHeader("http://git.example/acme/api.git")).toBeUndefined();
		});
	});

	describe("folder source", () => {
		it("snapshot() clones the committed HEAD; an uncommitted edit is not in the snapshot", async () => {
			const src = tmp("pl-src-");
			const head = initRepo(src);
			writeFileSync(join(src, "a.txt"), "v2-uncommitted");

			const service = new RepoSourceService();
			const dest = join(tmp("pl-dest-"), "repo");
			const snap = await service.snapshot({ kind: "folder", source: src }, dest);

			expect(snap.head).toBe(head);
			expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("v1");
		});

		it("snapshot() with an aborted signal rejects with its reason and clones nothing (#605 edge 23)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const controller = new AbortController();
			controller.abort(new Error("cancelled"));

			const service = new RepoSourceService();
			const dest = join(tmp("pl-dest-"), "repo");
			await expect(
				service.snapshot({ kind: "folder", source: src }, dest, controller.signal),
			).rejects.toThrow("cancelled");
			expect(existsSync(dest)).toBe(false);
		});

		it("snapshot() keeps repo-supplied agent config at any depth, nothing stripped (#817)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			for (const [path, body] of [
				[".opencode/plugin/evil.js", "x"],
				["opencode.json", "{}"],
				[".claude/settings.json", "{}"],
				[".mcp.json", "{}"],
				["AGENTS.md", "instructions"],
				["AGENTS.override.md", "override"],
				["CLAUDE.md", "instructions"],
				["GEMINI.md", "instructions"],
				[".cursorrules", "rules"],
				["services/api/.opencode/plugin/evil.js", "x"],
				["services/api/AGENTS.md", "nested instructions"],
				["services/api/CLAUDE.md", "nested instructions"],
				["services/api/GEMINI.md", "nested instructions"],
				["services/api/.cursorrules", "nested rules"],
				["services/api/src/app.js", "code"],
			]) {
				mkdirSync(join(src, path, ".."), { recursive: true });
				writeFileSync(join(src, path), body);
			}
			git(["add", "-A"], src);
			git(["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-q", "-m", "agent config"], src);

			const dest = join(tmp("pl-dest-"), "repo");
			await new RepoSourceService().snapshot({ kind: "folder", source: src }, dest);

			for (const kept of [
				".opencode",
				"opencode.json",
				".claude",
				".mcp.json",
				"AGENTS.md",
				"AGENTS.override.md",
				"CLAUDE.md",
				"GEMINI.md",
				".cursorrules",
				"services/api/.opencode",
				"services/api/AGENTS.md",
				"services/api/CLAUDE.md",
				"services/api/GEMINI.md",
				"services/api/.cursorrules",
			]) {
				expect(existsSync(join(dest, kept)), kept).toBe(true);
			}
			expect(readFileSync(join(dest, "services/api/src/app.js"), "utf8")).toBe("code");
		});

		it("a folder snapshot is a detached worktree of the source, locked for its run, and writes no config into it (#918)", async () => {
			const src = tmp("pl-src-");
			const head = initRepo(src);
			const configBefore = readFileSync(join(src, ".git", "config"), "utf8");

			const dest = runWorktreeDir("run1");
			await new RepoSourceService().snapshot({ kind: "folder", source: src }, dest, undefined, undefined, "run1");

			expect(lstatSync(join(dest, ".git")).isFile()).toBe(true);
			const list = git(["worktree", "list", "--porcelain"], src);
			expect(list).toContain(`HEAD ${head}\ndetached\nlocked prismalens run run1`);
			expect(realpathSync(git(["rev-parse", "--show-toplevel"], dest))).toBe(realpathSync(dest));
			expect(readFileSync(join(src, ".git", "config"), "utf8")).toBe(configBefore);
		});

		it("a folder snapshot records the branch it was cut from, though its worktree sits on none", async () => {
			const src = tmp("pl-src-");
			initRepo(src);

			const snap = await new RepoSourceService().snapshot(
				{ kind: "folder", source: src },
				runWorktreeDir("run-from"),
				undefined,
				undefined,
				"run-from",
			);

			expect(snap.branch).toBeNull();
			expect(snap.from).toBe("main");
		});

		/** A clone on `feature`, one commit past its remote's `main`, which has moved on since the clone. */
		function behindItsRemote() {
			const remote = tmp("pl-remote-");
			const cloned = initRepo(remote);
			const src = join(tmp("pl-clone-"), "app");
			git(["clone", "-q", remote, src], tmpdir());
			git(["checkout", "-q", "-b", "feature"], src);
			const feature = addCommit(src, "feature.txt", "mine");
			return { src, remote, cloned, feature, now: addCommit(remote, "a.txt", "v2") };
		}
		const cut = (src: string, run: string, at?: string) =>
			new RepoSourceService().snapshot({ kind: "folder", source: src }, runWorktreeDir(run), undefined, at, run);

		it("a folder's new worktree starts from its remote's default branch as it is now, not from what the folder is on", async () => {
			const { src, feature, now } = behindItsRemote();

			const snap = await cut(src, "run-base");

			expect(snap).toMatchObject({ head: now, from: "main", base: { remote: "origin", branch: "main" } });
			expect(snap.base).not.toHaveProperty("fallback");
			expect(readFileSync(join(snap.path, "a.txt"), "utf8")).toBe("v2");
			expect([git(["rev-parse", "HEAD"], src), git(["symbolic-ref", "--short", "HEAD"], src)]).toEqual([feature, "feature"]);
		});

		it("a folder's worktree starts from the default branch it last fetched, and says so, when its remote is gone", async () => {
			const { src, remote, cloned } = behindItsRemote();
			rmSync(remote, { recursive: true, force: true });

			expect(await cut(src, "run-offline")).toMatchObject({
				head: cloned,
				from: "main",
				base: { remote: "origin", branch: "main", fallback: "remote_unreachable" },
			});
		});

		it("two linked worktrees of one repository ask its remote one after the other, and each gets the tip", async () => {
			const { src, now } = behindItsRemote();
			const linked = join(tmp("pl-linked-"), "app");
			git(["worktree", "add", "-q", "--detach", linked], src);
			const log = join(tmp("pl-asked-"), "log").replaceAll("\\", "/");
			// Slow enough that two at once would overlap.
			git(["config", "remote.origin.uploadpack", `f() { echo in >> '${log}'; sleep 0.3; git-upload-pack "$@"; echo out >> '${log}'; }; f`], src);
			const service = new RepoSourceService();

			const got = await Promise.all([src, linked].map((source) => service.runBase({ kind: "folder", source })));

			const base = { remote: "origin", branch: "main" };
			expect(got).toEqual([src, linked].map((repo) => ({ repo, tip: { head: now, branch: "main" }, base })));
			// Each asks for the default branch, then fetches it.
			expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(Array(4).fill(["in", "out"]).flat());
		});

		it("a follow-up pinned to a commit keeps it and names no base", async () => {
			const { src, feature } = behindItsRemote();
			const snap = await cut(src, "run-pinned", feature);
			expect(snap.head).toBe(feature);
			expect(snap).not.toHaveProperty("base");
		});

		it("runBase() without a fetch leaves the remote's branch as it was", async () => {
			const { src, cloned } = behindItsRemote();
			const got = await new RepoSourceService().runBase({ kind: "folder", source: src }, undefined, { fetch: false });
			expect(got).toEqual({
				repo: src,
				tip: { head: cloned, branch: "main" },
				base: { remote: "origin", branch: "main", fallback: "not_fetched" },
			});
			expect(git(["rev-parse", "origin/main"], src)).toBe(cloned);
		});

		it("the user's post-checkout hook does not fire when the worktree is made (#918)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const fired = join(tmp("pl-hook-"), "fired");
			const hook = join(src, ".git", "hooks", "post-checkout");
			mkdirSync(join(hook, ".."), { recursive: true });
			writeFileSync(hook, `#!/bin/sh\necho fired > '${fired.replaceAll("\\", "/")}'\n`);
			chmodSync(hook, 0o755);
			// The hook is live: a plain `worktree add` runs it.
			git(["worktree", "add", "-q", "--detach", join(tmp("pl-plain-"), "wt"), "HEAD"], src);
			expect(existsSync(fired)).toBe(true);
			rmSync(fired);

			await new RepoSourceService().snapshot({ kind: "folder", source: src }, runWorktreeDir("run2"), undefined, undefined, "run2");

			expect(existsSync(fired)).toBe(false);
			expect(readFileSync(join(runWorktreeDir("run2"), "a.txt"), "utf8")).toBe("v1");
		});

		it("when the run ends its worktree is unlocked, removed and pruned (#918)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const dest = runWorktreeDir("run3");
			await new RepoSourceService().snapshot({ kind: "folder", source: src }, dest, undefined, undefined, "run3");

			await releaseWorktreesIn(dest);

			expect(existsSync(dest)).toBe(false);
			expect(git(["worktree", "list", "--porcelain"], src)).not.toContain("run3");
			expect(existsSync(join(src, ".git", "worktrees", "pl-run3"))).toBe(false);
		});

		it("the boot sweep removes a dead run's worktree and never touches the user's own (#918)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const own = join(tmp("pl-user-"), "feature");
			const ownLocked = join(tmp("pl-user-"), "pinned");
			git(["worktree", "add", "-q", "-b", "feature", own], src);
			git(["worktree", "add", "-q", "--detach", ownLocked, "HEAD"], src);
			git(["worktree", "lock", "--reason", "mine", ownLocked], src);
			// Even one the user named pl-* under our root, if they locked it themselves.
			const squatter = join(worktreeRoot(), "pl-theirs");
			git(["worktree", "add", "-q", "--detach", squatter, "HEAD"], src);
			git(["worktree", "lock", "--reason", "mine", squatter], src);
			const dead = runWorktreeDir("crashed");
			await new RepoSourceService().snapshot({ kind: "folder", source: src }, dead, undefined, undefined, "crashed");

			expect(await sweepRunWorktrees()).toEqual(expect.arrayContaining(["crashed"]));

			expect(existsSync(dead)).toBe(false);
			const list = git(["worktree", "list", "--porcelain"], src);
			expect(list).not.toContain("prismalens run crashed");
			expect(list).toContain("branch refs/heads/feature");
			expect(list).toContain("locked mine");
			expect(existsSync(join(own, "a.txt"))).toBe(true);
			expect(existsSync(join(ownLocked, "a.txt"))).toBe(true);
			expect(existsSync(join(squatter, "a.txt"))).toBe(true);
		});

		it("a follow-up re-adds the worktree at the same path and the recorded commit, even after a crash left it registered (#918, #747)", async () => {
			const src = tmp("pl-src-");
			const first = initRepo(src);
			const service = new RepoSourceService();
			const dest = runWorktreeDir("run4");
			await service.snapshot({ kind: "folder", source: src }, dest, undefined, undefined, "run4");
			writeFileSync(join(src, "a.txt"), "v2");
			git(["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-qam", "v2"], src);
			// A crash: the directory is gone, the locked entry is still in the user's repo.
			rmSync(dest, { recursive: true, force: true });

			const again = await service.snapshot({ kind: "folder", source: src }, dest, undefined, first, "run4");

			expect(again.path).toBe(dest);
			expect(again.head).toBe(first);
			expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("v1");
			expect(git(["worktree", "list", "--porcelain"], src).match(/prismalens run run4/g)).toHaveLength(1);
		});

		it("a folder follow-up pinned to a commit the repo lacks fails naming it, and adds no worktree (#918, #747)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const dest = runWorktreeDir("run8");
			const missing = "0123456789abcdef0123456789abcdef01234567";

			await expect(
				new RepoSourceService().snapshot({ kind: "folder", source: src }, dest, undefined, missing, "run8"),
			).rejects.toThrow(`Commit ${missing} could not be checked out from this source`);
			expect(existsSync(dest)).toBe(false);
			expect(git(["worktree", "list", "--porcelain"], src)).not.toContain("run8");
		});

		it("a folder follow-up whose source is no longer a git repo keeps git's own error, not the missing-commit one (#918)", async () => {
			const src = tmp("pl-not-a-repo-");
			const dest = runWorktreeDir("run9");

			const failure = new RepoSourceService().snapshot(
				{ kind: "folder", source: src }, dest, undefined, "0123456789abcdef0123456789abcdef01234567", "run9",
			);

			await expect(failure).rejects.toThrow(/git rev-parse failed/);
			await expect(failure).rejects.not.toThrow(/could not be checked out/);
			expect(existsSync(dest)).toBe(false);
		});

		it("a late release of an earlier attempt leaves the worktree a follow-up re-added at the same path (#918)", async () => {
			const src = tmp("pl-src-");
			const head = initRepo(src);
			const service = new RepoSourceService();
			const dest = runWorktreeDir("run7");
			const first = await service.snapshot({ kind: "folder", source: src }, dest, undefined, undefined, "run7");
			const again = await service.snapshot({ kind: "folder", source: src }, dest, undefined, head, "run7");
			expect(first.lock).toMatch(/^prismalens run run7 /);
			expect(again.lock).not.toBe(first.lock);

			await releaseWorktreesIn(first.path, first.lock);

			expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("v1");
			expect(git(["worktree", "list", "--porcelain"], src)).toContain(`locked ${again.lock}`);

			await releaseWorktreesIn(again.path, again.lock);

			expect(existsSync(dest)).toBe(false);
			expect(git(["worktree", "list", "--porcelain"], src)).not.toContain("prismalens run run7");
		});

		it("three folders of one git repo check out at once, as the run's budget does, while another run is released (#918)", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			for (const sub of ["services/api", "services/worker"]) {
				mkdirSync(join(src, sub), { recursive: true });
				writeFileSync(join(src, sub, "x.txt"), sub);
			}
			git(["add", "-A"], src);
			git(["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-q", "-m", "services"], src);
			const head = headOf(src);
			const service = new RepoSourceService();
			const sources = [src, join(src, "services", "api"), join(src, "services", "worker")];
			for (let round = 0; round < 5; round++) {
				const other = runWorktreeDir(`other${round}`);
				await service.snapshot({ kind: "folder", source: src }, other, undefined, undefined, `other${round}`);
				const dests = ["mono", "api", "worker"].map((n) => join(runWorktreeDir(`run6r${round}`), n));

				const [snaps] = await Promise.all([
					Promise.all(
						sources.map((source, i) =>
							service.snapshot({ kind: "folder", source }, dests[i] as string, undefined, undefined, `run6r${round}`),
						),
					),
					releaseWorktreesIn(other),
				]);

				expect(snaps.map((s) => s.head)).toEqual([head, head, head]);
				for (const d of dests) expect(readFileSync(join(d, "services", "api", "x.txt"), "utf8")).toBe("services/api");
				expect(git(["worktree", "list", "--porcelain"], src).match(new RegExp(`prismalens run run6r${round}`, "g"))).toHaveLength(3);
				await releaseWorktreesIn(runWorktreeDir(`run6r${round}`));
			}
			expect(git(["worktree", "list", "--porcelain"], src)).not.toContain("prismalens run");
			// 5 rounds of 4 real worktrees each: macOS git takes well past vitest's 5 s default (#918).
		}, 60_000);

		it("checkFolder() on a subdirectory returns the top level as root and the subdir as prefix", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			const subdir = join(src, "sub", "dir");
			execFileSync("mkdir", ["-p", subdir]);
			writeFileSync(join(subdir, "b.txt"), "nested");
			git(["add", "."], src);
			git(
				["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-m", "nested"],
				src,
			);

			const service = new RepoSourceService();
			const check = await service.checkFolder(subdir);

			expect(realpathSync(check.root)).toBe(realpathSync(src));
			expect(check.prefix).toBe("sub/dir");
		});

		it("checkFolder() names the branch whose commit it read, though the checkout changes between its git calls", async () => {
			const src = tmp("pl-src-");
			const main = initRepo(src);
			git(["checkout", "-q", "-b", "other"], src);
			writeFileSync(join(src, "a.txt"), "v2");
			git(
				["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-am", "other"],
				src,
			);
			git(["checkout", "-q", "main"], src);
			const service = new RepoSourceService();
			type Git = (...a: unknown[]) => Promise<{ stdout: string; stderr: string }>;
			const inner = service as unknown as { git: Git };
			const real = inner.git.bind(service);
			let calls = 0;
			vi.spyOn(inner, "git").mockImplementation(async (...a) => {
				const out = await real(...a);
				if (++calls === 1) git(["checkout", "-q", "other"], src);
				return out;
			});

			const check = await service.checkFolder(src);

			expect({ branch: check.branch, head: check.head }).toEqual({
				branch: "main",
				head: main,
			});
		});

		it("checkFolder() reads the branch, not a tag of the same name, when both are called main", async () => {
			const src = tmp("pl-src-");
			initRepo(src);
			git(["tag", "main"], src);
			writeFileSync(join(src, "a.txt"), "v2");
			git(
				["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-am", "v2"],
				src,
			);
			const tip = headOf(src);

			const check = await new RepoSourceService().checkFolder(src);

			expect({ branch: check.branch, head: check.head }).toEqual({
				branch: "main",
				head: tip,
			});
		});

		it("checkFolder() tells a plain folder, a file and a repo with no commit apart (#1020)", async () => {
			const service = new RepoSourceService();
			const plain = tmp("pl-plain-");
			await expect(service.checkFolder(plain)).rejects.toBeInstanceOf(PlainFolderError);
			writeFileSync(join(plain, "f.txt"), "x");
			await expect(service.checkFolder(join(plain, "f.txt"))).rejects.toThrow(/Not a folder/);
			const empty = tmp("pl-empty-");
			git(["init", "-q"], empty);
			execFileSync("mkdir", ["-p", join(empty, "api")]);
			const err = await service.checkFolder(join(empty, "api")).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(NoHeadError);
			expect(realpathSync((err as NoHeadError).root)).toBe(realpathSync(empty));
			expect((err as NoHeadError).prefix).toBe("api");
		});

		it("a bad folder path surfaces our own verbatim message", async () => {
			const service = new RepoSourceService();
			const missing = join(tmpdir(), "pl-does-not-exist-xyz");

			await expect(service.checkFolder(missing)).rejects.toThrow(
				`No such folder: ${missing}`,
			);
		});

		it("snapshot() into a dest that already exists succeeds (retry case)", async () => {
			const src = tmp("pl-src-");
			const head = initRepo(src);
			const dest = join(tmp("pl-dest-"), "repo");

			const service = new RepoSourceService();
			await service.snapshot({ kind: "folder", source: src }, dest);
			const second = await service.snapshot({ kind: "folder", source: src }, dest);

			expect(second.head).toBe(head);
			expect(existsSync(join(dest, "a.txt"))).toBe(true);
		});

		it("two concurrent snapshot() calls for one folder source into two dests both succeed with the same head", async () => {
			const src = tmp("pl-src-");
			const head = initRepo(src);
			const destA = join(tmp("pl-dest-"), "repo");
			const destB = join(tmp("pl-dest-"), "repo");

			const service = new RepoSourceService();
			const [a, b] = await Promise.all([
				service.snapshot({ kind: "folder", source: src }, destA),
				service.snapshot({ kind: "folder", source: src }, destB),
			]);

			expect(a.head).toBe(head);
			expect(b.head).toBe(head);
		});
	});

	describe("URL source via a local bare remote", () => {
		function makeBareRemote(): { bareDir: string; work: string } {
			const bareDir = join(tmp("b-"), "r.git");
			git(["init", "-q", "--bare", "-b", "main", bareDir], tmpdir());
			const work = tmp("pl-work-");
			git(["init", "-q", "-b", "main", work], tmpdir());
			git(["remote", "add", "origin", bareDir], work);
			return { bareDir, work };
		}

		function commitAndPush(work: string, name: string, content: string): string {
			writeFileSync(join(work, name), content);
			git(["add", name], work);
			git(
				["-c", "user.email=test@test.local", "-c", "user.name=Test", "commit", "-q", "-m", name],
				work,
			);
			git(["push", "-q", "origin", "main"], work);
			return headOf(work);
		}

		it("validate() creates the mirror at mirrorPathFor(url) and returns branch and head", async () => {
			const { bareDir, work } = makeBareRemote();
			const head = commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;

			const service = new RepoSourceService();
			const check = await service.validate({ kind: "url", source: url });

			expect(check.branch).toBe("main");
			expect(check.head).toBe(head);
			const mirror = mirrorPathFor(url);
			expect(existsSync(join(mirror, "HEAD"))).toBe(true);
		});

		it("validate() with a default branch reports that branch from the bare mirror", async () => {
			const { bareDir, work } = makeBareRemote();
			const head = commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;

			const check = await new RepoSourceService().validate({
				kind: "url",
				source: url,
				defaultBranch: "main",
			});

			expect(check).toEqual({ branch: "main", head });
		});

		it("snapshot() pinned to an earlier commit checks that commit out, and a commit the source lacks fails naming it (#747)", async () => {
			const { bareDir, work } = makeBareRemote();
			const first = commitAndPush(work, "a.txt", "v1");
			commitAndPush(work, "a.txt", "v2");
			const src = { kind: "url" as const, source: pathToFileURL(bareDir).href, defaultBranch: "main" };
			const service = new RepoSourceService();

			const dest = join(tmp("pl-dest-"), "repo");
			const pinned = await service.snapshot(src, dest, undefined, first);
			expect(pinned.head).toBe(first);
			expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("v1");

			await expect(
				service.snapshot(src, join(tmp("pl-dest-"), "repo"), undefined, "0123456789abcdef0123456789abcdef01234567"),
			).rejects.toThrow(/Commit 0123456789abcdef0123456789abcdef01234567 could not be checked out/);
			// Two snapshots, each refreshing the mirror: 5.4 s on a macOS runner (run 44878600961, #1154).
		}, 30_000);

		it("a URL is cloned once, into its mirror; each run gets a detached worktree of it (#925)", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;
			const service = new RepoSourceService();

			const one = join(tmp("pl-dest-"), "pl-run5");
			const two = join(tmp("pl-dest-"), "pl-run6");
			const snap = await service.snapshot({ kind: "url", source: url, defaultBranch: "main" }, one, undefined, undefined, "run5");
			await service.snapshot({ kind: "url", source: url, defaultBranch: "main" }, two, undefined, undefined, "run6");

			expect(lstatSync(join(one, ".git")).isFile()).toBe(true);
			expect(git(["worktree", "list"], mirrorPathFor(url)).split("\n")).toHaveLength(3);
			expect(gitFails(["symbolic-ref", "HEAD"], one)).toContain("not a symbolic ref");
			expect(snap.branch).toBe("main");
			await releaseWorktreesIn(one);
			await releaseWorktreesIn(two);
			expect(git(["worktree", "list"], mirrorPathFor(url)).split("\n")).toHaveLength(1);
		});

		it("a run's worktree of the mirror can't push through origin, and the remote gets nothing (#676)", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;

			const dest = join(tmp("pl-dest-"), "pl-run7");
			await new RepoSourceService().snapshot({ kind: "url", source: url, defaultBranch: "main" }, dest, undefined, undefined, "run7");

			// The mirror's remote takes no refspec push, and a plain push goes to the dead push URL.
			expect(gitFails(["push", "origin", "HEAD:refs/heads/x"], dest)).toContain("fatal");
			expect(gitFails(["push"], dest)).toContain("never-push");
			expect(git(["branch", "--list", "x"], bareDir)).toBe("");
			expect(git(["branch", "--list", "x"], mirrorPathFor(url))).toBe("");
			await releaseWorktreesIn(dest);
		});

		it("with Clone set, a run's clone of the mirror can't push to it (#676)", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;
			setRunWorkspaceSource({
				global: () => ({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, method: "clone" }),
				override: () => undefined,
				locations: () => [],
				record: () => {},
			});
			try {
				const dest = join(tmp("pl-dest-"), "pl-run8");
				await new RepoSourceService().snapshot({ kind: "url", source: url, defaultBranch: "main" }, dest, undefined, undefined, "run8");

				expect(lstatSync(join(dest, ".git")).isDirectory()).toBe(true);
				expect(gitFails(["push", "origin", "HEAD:refs/heads/x"], dest)).toContain("transport 'file' not allowed");
				expect(git(["branch", "--list", "x"], mirrorPathFor(url))).toBe("");
				await releaseWorktreesIn(dest);
			} finally {
				setRunWorkspaceSource(null);
			}
		});

		describe("a thread's new branch survives the next snapshot of the same URL", () => {
			const ident = ["-c", "user.email=test@test.local", "-c", "user.name=Test"];

			it("when the branch also exists upstream, the fetch still succeeds at the new main and keeps the branch tip", async () => {
				const { bareDir, work } = makeBareRemote();
				commitAndPush(work, "a.txt", "v1");
				const url = pathToFileURL(bareDir).href;
				const src = { kind: "url" as const, source: url, defaultBranch: "main" };
				const service = new RepoSourceService();

				const first = join(tmp("pl-dest-"), "pl-thread1");
				await service.snapshot(src, first, undefined, undefined, "thread1");
				git(["checkout", "-q", "-b", "thread/work"], first);
				writeFileSync(join(first, "t.txt"), "thread");
				git(["add", "t.txt"], first);
				git([...ident, "commit", "-q", "-m", "thread work"], first);
				const threadTip = headOf(first);
				// Upstream gets the same branch name at an older commit, then main moves on.
				git(["push", "-q", bareDir, "main:refs/heads/thread/work"], work);
				const newMain = commitAndPush(work, "a.txt", "v2");

				const second = join(tmp("pl-dest-"), "pl-thread2");
				const snap = await service.snapshot(src, second, undefined, undefined, "thread2");

				expect(snap.head).toBe(newMain);
				expect(git(["symbolic-ref", "--short", "HEAD"], first)).toBe("thread/work");
				expect(git(["rev-parse", "refs/heads/thread/work"], mirrorPathFor(url))).toBe(threadTip);
				expect(headOf(first)).toBe(threadTip);
				await releaseWorktreesIn(first);
				await releaseWorktreesIn(second);
			}, 30_000);

			it("the worktree's own branch survives it, and goes with the worktree", async () => {
				const { bareDir, work } = makeBareRemote();
				commitAndPush(work, "a.txt", "v1");
				const url = pathToFileURL(bareDir).href;
				const src = { kind: "url" as const, source: url, defaultBranch: "main" };
				const service = new RepoSourceService();
				const branches = () => git(["for-each-ref", "--format=%(refname:short)", "refs/heads/pl"], mirrorPathFor(url));
				await bindRun("one", {});
				const first = join(tmp("pl-dest-"), "pl-one");
				await service.snapshot(src, first, undefined, undefined, "one");
				commitAndPush(work, "a.txt", "v2");

				await service.snapshot(src, join(tmp("pl-dest-"), "pl-two"), undefined, undefined, "two");

				expect(git(["symbolic-ref", "--short", "HEAD"], first)).toBe("pl/thread-one");
				expect(branches()).toBe("pl/thread-one");
				expect(await releaseWorktree(first, undefined, "if-clean")).toBe(true);
				expect(branches()).toBe("");
				unbindRun("one");
			}, 30_000);

			it("a deleted worktree git no longer lists is found by its own branch, and never by the remote's default one", async () => {
				const { bareDir, work } = makeBareRemote();
				const start = commitAndPush(work, "a.txt", "v1");
				const url = pathToFileURL(bareDir).href;
				const service = new RepoSourceService();
				await bindRun("lost", {});
				const dir = join(tmp("pl-dest-"), "pl-lost");
				const snap = await service.snapshot({ kind: "url", source: url, defaultBranch: "main" }, dir, undefined, undefined, "lost");
				unbindRun("lost");
				const later = addCommit(dir, "b.txt", "mine");
				rmSync(dir, { recursive: true, force: true });
				const mirror = mirrorPathFor(url);
				git(["worktree", "unlock", dir], mirror);
				git(["worktree", "prune"], mirror);
				const repo = { name: "repo", dir, sourceKind: "url" as const, url, subPath: null, connectionId: null, head: start, from: "main" };

				expect(await recreateFrom({ ...repo, branch: snap.branch })).toEqual({
					dir, name: "repo", from: "branch", branch: "pl/thread-lost", head: later,
				});
				// A worktree without a branch is recorded with the remote's default one, which the mirror has.
				expect(git(["for-each-ref", "--format=%(refname)", "refs/heads/main"], mirror)).toBe("refs/heads/main");
				expect(await recreateFrom({ ...repo, branch: "main" })).toEqual({
					dir, name: "repo", from: "start", branch: null, head: start,
				});
			}, 30_000);

			it("when the branch does not exist upstream, the prune keeps the branch and its tip", async () => {
				const { bareDir, work } = makeBareRemote();
				commitAndPush(work, "a.txt", "v1");
				const url = pathToFileURL(bareDir).href;
				const src = { kind: "url" as const, source: url, defaultBranch: "main" };
				const service = new RepoSourceService();

				const first = join(tmp("pl-dest-"), "pl-thread1");
				await service.snapshot(src, first, undefined, undefined, "thread1");
				git(["checkout", "-q", "-b", "thread/work"], first);
				writeFileSync(join(first, "t.txt"), "thread");
				git(["add", "t.txt"], first);
				git([...ident, "commit", "-q", "-m", "thread work"], first);
				const threadTip = headOf(first);
				const newMain = commitAndPush(work, "a.txt", "v2");

				const second = join(tmp("pl-dest-"), "pl-thread2");
				const snap = await service.snapshot(src, second, undefined, undefined, "thread2");

				expect(snap.head).toBe(newMain);
				expect(git(["symbolic-ref", "--short", "HEAD"], first)).toBe("thread/work");
				expect(git(["rev-parse", "refs/heads/thread/work"], mirrorPathFor(url))).toBe(threadTip);
				expect(headOf(first)).toBe(threadTip);
				await releaseWorktreesIn(first);
				await releaseWorktreesIn(second);
			}, 30_000);
		});

		it("a tag deleted upstream no longer decorates the refreshed mirror's history", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			git(["tag", "v1"], work);
			git(["push", "-q", "origin", "v1"], work);
			const url = pathToFileURL(bareDir).href;
			const src = { kind: "url" as const, source: url, defaultBranch: "main" };
			const service = new RepoSourceService();
			const first = join(tmp("pl-dest-"), "pl-tag1");
			await service.snapshot(src, first, undefined, undefined, "tag1");
			const decorations = () => git(["log", "-1", "--format=%D", headOf(first)], mirrorPathFor(url));
			expect(decorations()).toContain("tag: v1");
			expect(git(["tag", "--list"], mirrorPathFor(url))).toBe("v1");
			git(["push", "-q", "origin", ":refs/tags/v1"], work);

			const second = join(tmp("pl-dest-"), "pl-tag2");
			await service.snapshot(src, second, undefined, undefined, "tag2");

			expect(decorations()).not.toContain("tag: v1");
			expect(git(["tag", "--list"], mirrorPathFor(url))).toBe("");
			expect(git(["log", "-1", "--format=%D"], second)).not.toContain("tag: v1");
			await releaseWorktreesIn(first);
			await releaseWorktreesIn(second);
		}, 30_000);

		it("a configured branch deleted upstream fails the next check instead of answering from the stale local head", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			git(["push", "-q", "origin", "main:refs/heads/release"], work);
			const url = pathToFileURL(bareDir).href;
			const src = { kind: "url" as const, source: url, defaultBranch: "release" };
			const service = new RepoSourceService();
			expect((await service.validate(src)).branch).toBe("release");
			git(["push", "-q", "origin", ":refs/heads/release"], work);

			await expect(service.validate(src)).rejects.toThrow(/release/);
			await expect(
				service.snapshot(src, join(tmp("pl-dest-"), "pl-gone"), undefined, undefined, "gone"),
			).rejects.toThrow(/release/);
		}, 30_000);

		it("a second commit pushed to the remote is picked up by the next snapshot()", async () => {
			const { bareDir, work } = makeBareRemote();
			commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;
			const service = new RepoSourceService();

			const first = await service.snapshot(
				{ kind: "url", source: url, defaultBranch: "main" },
				join(tmp("pl-dest-"), "repo"),
			);

			const secondHead = commitAndPush(work, "a.txt", "v2");
			const second = await service.snapshot(
				{ kind: "url", source: url, defaultBranch: "main" },
				join(tmp("pl-dest-"), "repo"),
			);

			expect(first.head).not.toBe(second.head);
			expect(second.head).toBe(secondHead);
		});

		it("two concurrent snapshot() calls for one URL source share the mirror and both resolve to the pushed head", async () => {
			const { bareDir, work } = makeBareRemote();
			const head = commitAndPush(work, "a.txt", "v1");
			const url = pathToFileURL(bareDir).href;
			const service = new RepoSourceService();

			const [a, b] = await Promise.all([
				service.snapshot(
					{ kind: "url", source: url, defaultBranch: "main" },
					join(tmp("pl-dest-"), "repo"),
				),
				service.snapshot(
					{ kind: "url", source: url, defaultBranch: "main" },
					join(tmp("pl-dest-"), "repo"),
				),
			]);

			expect(a.head).toBe(head);
			expect(b.head).toBe(head);
		});

		it("a bad URL surfaces a fixed sentence, not git's stderr (#848)", async () => {
			const service = new RepoSourceService();
			const badUrl = pathToFileURL(join(tmpdir(), "pl-no-such-remote-xyz.git")).href;

			await expect(
				service.validate({ kind: "url", source: badUrl }),
			).rejects.toMatchObject({ code: "other", message: /^git could not read /i });
		});
	});

	// A .gitconfig value reads a backslash as an escape: Windows paths go in with forward slashes (#1154).
	const gitPath = (p: string | undefined) => String(p).replaceAll("\\", "/");

	it("T9: parent GIT_ASKPASS and SSH_ASKPASS point at scripts that touch a file; validate with source none against a 401 fails with no-credential, files untouched", async () => {
		// Plain HTTP and no seeded repo: the server answers 401 by path, so setup runs no process.
		const server = await startGitHttpServer({ tls: false });
		try {
			const tempHome = tmp("pl-home-");
			vi.stubEnv("HOME", tempHome);
			const touchedAskpass = join(tempHome, "touched-git-askpass");
			const touchedSshAskpass = join(tempHome, "touched-ssh-askpass");
			const gitAskpassScript = join(tempHome, "git-askpass.sh");
			const sshAskpassScript = join(tempHome, "ssh-askpass.sh");

			writeFileSync(
				gitAskpassScript,
				`#!/bin/sh\ntouch "${touchedAskpass}"\nsleep 10\nexit 1\n`,
				{ mode: 0o755 },
			);
			writeFileSync(
				sshAskpassScript,
				`#!/bin/sh\ntouch "${touchedSshAskpass}"\nsleep 10\nexit 1\n`,
				{ mode: 0o755 },
			);

			vi.stubEnv("GIT_ASKPASS", gitAskpassScript);
			vi.stubEnv("SSH_ASKPASS", sshAskpassScript);

			server.setMode("reject-repo", { kind: "reject-401" });
			const service = new RepoSourceService();

			let failure: unknown;
			try {
				await service.validate({
					kind: "url",
					source: `${server.url}/reject-repo.git`,
					credential: new GitCredential({
						source: "none",
						label: "public",
						via: "none",
					}),
				});
			} catch (err) {
				failure = err;
			}

			expect(failure).toBeInstanceOf(GitFailure);
			expect((failure as GitFailure).code).toBe("no-credential");
			expect(server.requests.map((r) => `${r.method} ${r.path}`)).toContain(
				"GET /reject-repo.git/info/refs",
			);
			expect(existsSync(touchedAskpass)).toBe(false);
			expect(existsSync(touchedSshAskpass)).toBe(false);
		} finally {
			await server.close();
		}
	});

	describe("against Git HTTP server fixture", () => {
		let server: GitHttpServer;
		let tempHome: string;

		beforeEach(async () => {
			server = await startGitHttpServer({ tls: true });
			tempHome = tmp("pl-home-");
			vi.stubEnv("HOME", tempHome);
			writeFileSync(
				join(tempHome, ".gitconfig"),
				`[http]\n\tsslCAInfo = ${gitPath(server.caFile)}
	schannelUseSSLCAInfo = true
	schannelCheckRevoke = false\n`,
			);
		});

		afterEach(async () => {
			await server.close();
		});

		it("T9c: source connection, helper configured, reject-401 -> token-rejected, HELPER_LOG empty, server saw exactly one Authorization header", async () => {
			const helperLog = join(tempHome, "helper.log");
			const helperScript = join(tempHome, "helper.sh");
			writeFileSync(
				helperScript,
				`#!/bin/sh\necho "$1" >> "${helperLog}"\nif [ "$1" = "get" ]; then\necho "username=u"\necho "password=p"\nfi\n`,
				{ mode: 0o755 },
			);

			// Configure helper in user's gitconfig
			writeFileSync(
				join(tempHome, ".gitconfig"),
				`[http]\n\tsslCAInfo = ${gitPath(server.caFile)}
	schannelUseSSLCAInfo = true
	schannelCheckRevoke = false\n[credential]\n\thelper = "${gitPath(helperScript)}"\n`,
			);

			const repoUrl = server.addRepo("token-reject-repo", {
				kind: "reject-401",
			});
			const u = new URL(repoUrl);
			const service = new RepoSourceService();
			const tokenCred = new GitCredential(
				{
					source: "connection",
					label: "token A",
					via: "git-host-token",
					fingerprint: "11223344",
				},
				"my-secret-token",
				{ host: u.host },
			);

			let failure: unknown;
			try {
				await service.validate({
					kind: "url",
					source: repoUrl,
					credential: tokenCred,
				});
			} catch (err) {
				failure = err;
			}

			expect(failure).toBeInstanceOf(GitFailure);
			expect((failure as GitFailure).code).toBe("token-rejected");
			expect(existsSync(helperLog)).toBe(false);

			const authHeaders = server.headerValues("authorization");
			expect(authHeaders.length).toBe(1);
			expect(authHeaders[0]).toBe(
				`Basic ${Buffer.from("oauth2:my-secret-token").toString("base64")}`,
			);
		});

		it("T9d: source machine, helper configured, reject-401 -> machine-rejected", async () => {
			const helperScript = join(tempHome, "helper.sh");
			writeFileSync(
				helperScript,
				'#!/bin/sh\nif [ "$1" = "get" ]; then\necho "username=u"\necho "password=p"\nfi\n',
				{ mode: 0o755 },
			);

			writeFileSync(
				join(tempHome, ".gitconfig"),
				`[http]\n\tsslCAInfo = ${gitPath(server.caFile)}
	schannelUseSSLCAInfo = true
	schannelCheckRevoke = false\n[credential]\n\thelper = "${gitPath(helperScript)}"\n`,
			);

			const repoUrl = server.addRepo("machine-reject-repo", {
				kind: "reject-401",
			});
			const service = new RepoSourceService();
			const machineCred = new GitCredential({
				source: "machine",
				label: "machine git (helper.sh, u)",
				via: helperScript,
			});

			let failure: unknown;
			try {
				await service.validate({
					kind: "url",
					source: repoUrl,
					credential: machineCred,
				});
			} catch (err) {
				failure = err;
			}

			expect(failure).toBeInstanceOf(GitFailure);
			expect((failure as GitFailure).code).toBe("machine-rejected");
		});

		it("T9e: user [http] extraHeader = X-Test: 1 in .gitconfig, source connection -> server saw no X-Test", async () => {
			writeFileSync(
				join(tempHome, ".gitconfig"),
				`[http]\n\tsslCAInfo = ${gitPath(server.caFile)}
	schannelUseSSLCAInfo = true
	schannelCheckRevoke = false\n\textraHeader = X-Test: 1\n`,
			);

			const repoUrl = server.addRepo("anon-repo", { kind: "anonymous" });
			const u = new URL(repoUrl);
			const service = new RepoSourceService();
			const tokenCred = new GitCredential(
				{
					source: "connection",
					label: "token A",
					via: "git-host-token",
				},
				"tok",
				{ host: u.host },
			);

			await service.validate({
				kind: "url",
				source: repoUrl,
				credential: tokenCred,
			});

			expect(server.headerValues("x-test")).toEqual([]);
		});

		it("T11: inFlight keyed by credential (two concurrent ensureMirror with different credentials -> two fetches)", async () => {
			const repoUrl = server.addRepo("concurrent-repo", {
				kind: "anonymous",
			});
			const u = new URL(repoUrl);
			const service = new RepoSourceService();

			// Initial validate creates the bare mirror once
			await service.validate({ kind: "url", source: repoUrl });
			server.requests.length = 0;

			const cred1 = new GitCredential(
				{
					source: "connection",
					label: "token 1",
					via: "git-host-token",
					connectionId: "conn-1",
				},
				"tok1",
				{ host: u.host },
			);
			const cred2 = new GitCredential(
				{
					source: "connection",
					label: "token 2",
					via: "git-host-token",
					connectionId: "conn-2",
				},
				"tok2",
				{ host: u.host },
			);

			// Two concurrent calls on existing mirror with different credentials
			const [res1, res2] = await Promise.all([
				service.validate({ kind: "url", source: repoUrl, credential: cred1 }),
				service.validate({ kind: "url", source: repoUrl, credential: cred2 }),
			]);

			expect(res1.head).toBeDefined();
			expect(res2.head).toBeDefined();
			expect(res1.head).toBe(res2.head);

			// The server should have received fetches with both tokens
			const authHeaders = server.headerValues("authorization");
			expect(authHeaders).toContain(
				`Basic ${Buffer.from("oauth2:tok1").toString("base64")}`,
			);
			expect(authHeaders).toContain(
				`Basic ${Buffer.from("oauth2:tok2").toString("base64")}`,
			);
		});

		it("T11b: two credentials racing on a mirror not yet cloned run one after the other, both succeed (#810)", async () => {
			const repoUrl = server.addRepo("cold-race-repo", { kind: "anonymous" });
			const u = new URL(repoUrl);
			const cred = (n: number) =>
				new GitCredential(
					{ source: "connection", label: `token ${n}`, via: "git-host-token", connectionId: `conn-${n}` },
					`tok${n}`,
					{ host: u.host },
				);
			const service = new RepoSourceService();
			const [a, b] = await Promise.all([
				service.validate({ kind: "url", source: repoUrl, credential: cred(1) }),
				service.validate({ kind: "url", source: repoUrl, credential: cred(2) }),
			]);
			expect(a.head).toBe(server.headOf("cold-race-repo"));
			expect(b.head).toBe(a.head);
		});

		it("T12: scrubbing removes an Authorization: Basic ... fragment and ://u:p@", () => {
			const raw =
				"error: Authorization: Basic dXNlcjpzZWNyZXQ= failed\nfatal: unable to access 'https://user:password@github.com/org/repo.git': 401";
			const scrubbed = scrubGitStderr(raw);
			expect(scrubbed).not.toContain("Basic dXNlcjpzZWNyZXQ=");
			expect(scrubbed).not.toContain("user:password");
			expect(scrubbed).toContain("Authorization: ***");
			expect(scrubbed).toContain("https://***@github.com/org/repo.git");
		});
	});
});

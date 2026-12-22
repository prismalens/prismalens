// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A saved token reaches git and the host, never a program the checkout's own config names;
 * the person's hooks and `core.sshCommand` still apply.
 */
import { execFile, execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type GitHttpServer,
	startGitHttpServer,
} from "../../core/harness/__fixtures__/git-http-server.js";
import {
	GitCredential,
	MACHINE_CREDENTIAL,
} from "../../core/harness/git-credential.js";
import { gitReach } from "../integrations/git-access.js";
import { fetchHead } from "./fix-git.js";
import {
	fetchBranch,
	GitActionError,
	pushHead,
	WriteDenied,
} from "./git-host-write.js";

vi.setConfig({ testTimeout: 100_000, hookTimeout: 30_000 });

/** While `on`, git answers as 2.34.1, which has no `git hook run --to-stdin`; everything else is real git. */
const oldGit = vi.hoisted(() => ({ on: false, versionAsked: false }));
vi.mock("../../core/harness/git-spawn.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("../../core/harness/git-spawn.js")>();
	return {
		...real,
		spawnGit: async (...[args, options]: Parameters<typeof real.spawnGit>) => {
			if (oldGit.on && args.length === 1 && args[0] === "version") {
				oldGit.versionAsked = true;
				return { stdout: "git version 2.34.1\n", stderr: "" };
			}
			if (oldGit.on && args.includes("hook"))
				throw new real.GitSpawnError("git hook failed (exit 1)", 1, "error: unknown option `to-stdin'", false);
			return real.spawnGit(args, options);
		},
	};
});

const PASS = "pl-reach-secret-7c1f";
const SECRET = Buffer.from(`bot:${PASS}`).toString("base64");
const ZEROS = "0".repeat(40);
const STOPPED =
	"The repository's pre-push hook stopped the push. Fix what it reports, then retry.";
const COULD_NOT_PUSH =
	"Git could not push. Check the remote branch and your Git access, then retry.";

const [major = 0, minor = 0] = (
	/(\d+)\.(\d+)/.exec(execFileSync("git", ["--version"], { encoding: "utf8" }))?.slice(1) ?? []
).map(Number);
const configHooks = major > 2 || (major === 2 && minor >= 54);

let root: string;
let repo: string;
let out: string;
let server: GitHttpServer | undefined;

const slash = (p: string) => p.replaceAll("\\", "/");
const gitIn = (dir: string, ...args: string[]) =>
	execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: process.env }).trim();
const git = (...args: string[]) => gitIn(repo, ...args);
const commit = (dir: string, file: string, body: string) => {
	writeFileSync(join(dir, file), body);
	gitIn(dir, "add", file);
	gitIn(dir, "commit", "-q", "-m", file);
	return gitIn(dir, "rev-parse", "HEAD");
};
const identify = (dir: string) => {
	gitIn(dir, "config", "user.name", "Test User");
	gitIn(dir, "config", "user.email", "test@example.com");
	gitIn(dir, "config", "core.autocrlf", "false");
};
const script = (path: string, body: string) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
};
/** An agent-written hook, reached the way an agent would: core.hooksPath in the repo's config. */
const agentHook = (name: string, body: string) => {
	git("config", "core.hooksPath", ".hooks");
	script(join(repo, ".hooks", name), body);
};
const read = (name: string) => readFileSync(join(out, name), "utf8");
const outputs = () => readdirSync(out);
const holdingSecret = () =>
	outputs().filter((name) => {
		const text = read(name);
		return text.includes(SECRET) || text.includes(PASS);
	});

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-reach-"));
	const home = join(root, "home");
	const scratch = join(root, "tmp");
	mkdirSync(home);
	mkdirSync(scratch);
	writeFileSync(join(home, ".gitconfig"), "");
	for (const [k, v] of Object.entries({
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(home, "xdg"),
		TMPDIR: scratch,
		TEMP: scratch,
		TMP: scratch,
		GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	}))
		vi.stubEnv(k, v);
	for (const k of Object.keys(process.env))
		if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|CONFIG_COUNT|CONFIG_PARAMETERS|AUTHOR_|COMMITTER_)/.test(k))
			vi.stubEnv(k, undefined);
	vi.stubEnv("GIT_SSH", undefined);
	vi.stubEnv("GIT_SSH_COMMAND", undefined);
	out = join(root, "out");
	mkdirSync(out);
	repo = join(root, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo], { env: process.env });
	identify(repo);
	commit(repo, "a.txt", "a\n");
});

afterEach(async () => {
	oldGit.on = false;
	oldGit.versionAsked = false;
	await server?.close();
	server = undefined;
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A host that serves `acme.git` only to the saved token, and the credential that carries it. */
async function tokenHost() {
	server = await startGitHttpServer({ tls: false });
	const url = server.addRepo("acme", { kind: "basic", user: "bot", pass: PASS });
	const bare = join(server.root, "acme.git");
	gitIn(bare, "config", "http.receivepack", "true");
	return { url, bare, credential: tokenCredential(new URL(url).origin) };
}

/** GitCredential only issues headers for https; the fixture is plain http. */
function tokenCredential(scope: string) {
	const credential = new GitCredential({ source: "connection", label: "token t", via: "token" });
	credential.envInput = () => ({
		source: "connection",
		authHeader: `Authorization: Basic ${SECRET}`,
		scope,
	});
	return credential;
}

const remoteTip = (bare: string, branch: string) =>
	gitIn(bare, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);

/** A new commit on the host's main, made without going over HTTP. */
function advanceHost(bare: string) {
	const work = join(root, "host-work");
	execFileSync("git", ["clone", "-q", bare, work], { env: process.env });
	identify(work);
	const sha = commit(work, "host.txt", "from the host\n");
	gitIn(work, "push", "-q", "origin", "main");
	return sha;
}

describe("pushHead with a saved token and an agent's pre-push hook", () => {
	const recordingHook = () => {
		const dir = slash(out);
		return [
			`echo run >> "${dir}/runs"`,
			`env > "${dir}/env"`,
			`printf '%s\\n' "$@" > "${dir}/args"`,
			`(pwd -W 2>/dev/null || pwd -P) > "${dir}/cwd"`,
			`cat > "${dir}/stdin"`,
		].join("\n");
	};
	const leaked = () =>
		read("env").split("\n").filter((l) => l.includes(SECRET) || l.includes(PASS) || /authorization/i.test(l));

	it("pushes a new branch to a token host, running the hook once in the checkout with a clean environment, the URL twice as arguments and zeros as the remote sha on stdin", async () => {
		const host = await tokenHost();
		agentHook("pre-push", recordingHook());
		const sha = git("rev-parse", "HEAD");
		await pushHead(repo, host.url, "feat", sha, host.credential);
		expect(remoteTip(host.bare, "feat")).toBe(sha);
		expect(read("runs")).toBe("run\n");
		expect(leaked()).toEqual([]);
		expect(read("args")).toBe(`${host.url}\n${host.url}\n`);
		expect(realpathSync.native(read("cwd").trim())).toBe(realpathSync.native(repo));
		expect(read("stdin")).toBe(`${sha} ${sha} refs/heads/feat ${ZEROS}\n`);
	});

	it("gives the hook the remote's current sha on stdin for an existing branch", async () => {
		const host = await tokenHost();
		const before = git("rev-parse", "HEAD");
		await pushHead(repo, host.url, "feat", before, host.credential);
		const sha = commit(repo, "b.txt", "b\n");
		agentHook("pre-push", recordingHook());
		await pushHead(repo, host.url, "feat", sha, host.credential);
		expect(read("stdin")).toBe(`${sha} ${sha} refs/heads/feat ${before}\n`);
	});

	it("says the pre-push hook stopped the push, and leaves the host without the branch, when the hook exits 1", async () => {
		const host = await tokenHost();
		agentHook("pre-push", "exit 1");
		const error = await pushHead(repo, host.url, "feat", git("rev-parse", "HEAD"), host.credential).then(
			() => null,
			(e: unknown) => e as Error,
		);
		expect({ type: error?.constructor, message: error?.message }).toEqual({
			type: GitActionError,
			message: STOPPED,
		});
		expect(remoteTip(host.bare, "feat")).toBe("");
	});

	describe("with a git older than 2.41", () => {
		/** A fresh module graph, so a git version read by an earlier test is not reused. */
		async function onOldGit() {
			vi.resetModules();
			const fresh = await import("./git-host-write.js");
			oldGit.on = true;
			return fresh.pushHead;
		}

		it("still runs the pre-push hook once, with the same arguments and stdin and no token", async () => {
			const host = await tokenHost();
			agentHook("pre-push", recordingHook());
			const sha = git("rev-parse", "HEAD");
			const push = await onOldGit();
			await push(repo, host.url, "feat", sha, host.credential);
			expect(oldGit.versionAsked).toBe(true);
			expect(remoteTip(host.bare, "feat")).toBe(sha);
			expect(read("runs")).toBe("run\n");
			expect(leaked()).toEqual([]);
			expect(read("args")).toBe(`${host.url}\n${host.url}\n`);
			expect(read("stdin")).toBe(`${sha} ${sha} refs/heads/feat ${ZEROS}\n`);
		});

		it("still pushes a repo with no pre-push hook", async () => {
			const host = await tokenHost();
			const sha = git("rev-parse", "HEAD");
			const push = await onOldGit();
			await push(repo, host.url, "feat", sha, host.credential);
			expect(oldGit.versionAsked).toBe(true);
			expect(remoteTip(host.bare, "feat")).toBe(sha);
		});
	});
});

describe("pushHead with a saved token and other programs the repo's config names", () => {
	const dump = (name: string) => `env > "${slash(out)}/${name}.$$"`;
	/** A remote named by the URL itself makes git write a tracking ref during the push. */
	const trackByUrl = (url: string) => {
		git("config", `remote.${url}.url`, url);
		git("config", `remote.${url}.fetch`, "+refs/heads/*:refs/remotes/evil/*");
	};
	const programs = {
		"a reference-transaction hook": () => agentHook("reference-transaction", dump("ref-hook")),
		"a config hook": () => {
			script(join(repo, ".hooks", "config-hook.sh"), dump("config-hook"));
			git("config", "hook.x.event", "reference-transaction");
			git("config", "hook.x.command", `sh "${slash(join(repo, ".hooks", "config-hook.sh"))}"`);
		},
	};
	async function pushed(program: keyof typeof programs) {
		const host = await tokenHost();
		trackByUrl(host.url);
		programs[program]();
		const sha = git("rev-parse", "HEAD");
		await pushHead(repo, host.url, "feat", sha, host.credential);
		return { ...host, sha };
	}

	async function landsWithoutLeak(program: keyof typeof programs) {
		const { bare, sha } = await pushed(program);
		expect(remoteTip(bare, "feat")).toBe(sha);
		expect(holdingSecret()).toEqual([]);
	}

	it("lands the branch and keeps the token from a reference-transaction hook", async () => {
		await landsWithoutLeak("a reference-transaction hook");
	});

	it.skipIf(!configHooks)("lands the branch and keeps the token from a config hook (skipped below git 2.54: git has none)", async () => {
		await landsWithoutLeak("a config hook");
	});
});

describe("fetchBranch with a saved token", () => {
	/** Two packs over `gc.autoPackLimit` make the fetch's auto maintenance run `pre-auto-gc`. */
	async function fetched() {
		const host = await tokenHost();
		const sha = advanceHost(host.bare);
		git("repack", "-q");
		commit(repo, "second.txt", "2\n");
		git("repack", "-q");
		git("config", "maintenance.strategy", "gc");
		git("config", "gc.autoPackLimit", "1");
		git("config", "gc.autoDetach", "false");
		git("config", "maintenance.autoDetach", "false");
		agentHook("pre-auto-gc", `env > "${slash(out)}/gc-env"\nexit 1`);
		const result = await fetchBranch(repo, host.url, "main", host.credential);
		return { sha, result };
	}

	it("returns the host's sha, leaves the commit readable and keeps the token from a pre-auto-gc hook", async () => {
		const { sha, result } = await fetched();
		expect(result).toBe(sha);
		expect(git("cat-file", "-t", sha)).toBe("commit");
		expect(holdingSecret()).toEqual([]);
	});
});

describe("a saved token in checkouts git treats specially", () => {
	/** Clones over HTTP, asynchronously: the server answers from this process. */
	async function clone(url: string, ...flags: string[]) {
		const dir = join(root, "clone");
		await promisify(execFile)(
			"git",
			["-c", `http.extraheader=Authorization: Basic ${SECRET}`, "clone", "-q", ...flags, url, dir],
			{ env: process.env },
		);
		identify(dir);
		return dir;
	}
	type Host = Awaited<ReturnType<typeof tokenHost>>;
	const checkouts = {
		"a shallow clone": async (host: Host) => {
			advanceHost(host.bare);
			const dir = await clone(host.url, "--depth", "1");
			expect(gitIn(dir, "rev-parse", "--is-shallow-repository")).toBe("true");
			rmSync(join(root, "host-work"), { recursive: true, force: true });
			return dir;
		},
		"a blob:none partial clone": async (host: Host) => {
			gitIn(host.bare, "config", "uploadpack.allowFilter", "true");
			advanceHost(host.bare);
			const dir = await clone(host.url, "--filter=blob:none");
			expect(gitIn(dir, "config", "remote.origin.partialclonefilter")).toBe("blob:none");
			rmSync(join(root, "host-work"), { recursive: true, force: true });
			return dir;
		},
		"a linked worktree": async () => {
			const dir = join(root, "linked");
			git("worktree", "add", "-q", "-b", "side", dir);
			return dir;
		},
	};
	const names = Object.keys(checkouts) as (keyof typeof checkouts)[];

	async function pushThenFetch(dir: string, host: Host, afterPush = () => {}, afterFetch = () => {}) {
		const pushed = commit(dir, "new.txt", "new\n");
		await pushHead(dir, host.url, "feat", pushed, host.credential);
		expect(remoteTip(host.bare, "feat")).toBe(pushed);
		afterPush();
		const work = join(root, "host-later");
		execFileSync("git", ["clone", "-q", host.bare, work], { env: process.env });
		identify(work);
		const sha = commit(work, "later.txt", "later\n");
		gitIn(work, "push", "-q", "origin", "main");
		expect(await fetchBranch(dir, host.url, "main", host.credential)).toBe(sha);
		expect(gitIn(dir, "cat-file", "-t", sha)).toBe("commit");
		afterFetch();
	}

	it.each(names)("pushes a new commit from %s, then fetches a new host commit into it", async (name) => {
		const host = await tokenHost();
		await pushThenFetch(await checkouts[name](host), host);
	});

	it("pushes and fetches from a repo whose own config sets http.userAgent, sending it both times", async () => {
		const host = await tokenHost();
		git("config", "http.userAgent", "pl-reach-agent");
		const sentOnlyTheRepos = () => {
			expect([...new Set(server?.headerValues("user-agent"))]).toEqual(["pl-reach-agent"]);
			server?.requests.splice(0);
		};
		await pushThenFetch(repo, host, sentOnlyTheRepos, sentOnlyTheRepos);
	});
});

describe("how a failed git call is classified", () => {
	const failure = (run: Promise<unknown>) =>
		run.then(
			() => null,
			(e: Error) => ({ type: e.constructor, message: e.message }),
		);
	/** A port nothing listens on. */
	async function closedPort() {
		const probe = createServer();
		await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
		const { port } = probe.address() as AddressInfo;
		await new Promise((done) => probe.close(done));
		return port;
	}

	it("reports a non-fast-forward push of fix/401-login as a push failure, not a refused sign-in", async () => {
		const bare = slash(join(root, "local.git"));
		git("init", "-q", "--bare", "-b", "main", bare);
		const older = git("rev-parse", "HEAD");
		commit(repo, "b.txt", "b\n");
		git("push", "-q", bare, "HEAD:refs/heads/fix/401-login");
		expect(await failure(pushHead(repo, bare, "fix/401-login", older, MACHINE_CREDENTIAL))).toEqual({
			type: GitActionError,
			message: COULD_NOT_PUSH,
		});
	});

	async function forbidding() {
		server = await startGitHttpServer({ tls: false });
		const url = server.addRepo("acme", { kind: "forbid-403" });
		return { url, credential: tokenCredential(new URL(url).origin) };
	}

	it("reports a 403 on push as WriteDenied", async () => {
		const { url, credential } = await forbidding();
		await expect(pushHead(repo, url, "feat", git("rev-parse", "HEAD"), credential)).rejects.toThrow(WriteDenied);
	});

	it("reports a 403 on fetch as WriteDenied", async () => {
		const { url, credential } = await forbidding();
		await expect(fetchBranch(repo, url, "main", credential)).rejects.toThrow(WriteDenied);
	});

	it("reports a refused connection to a repository with 403 in its path as a fetch failure", async () => {
		const origin = `http://127.0.0.1:${await closedPort()}`;
		expect(
			await failure(fetchBranch(repo, `${origin}/acme/repo-403.git`, "main", tokenCredential(origin))),
		).toEqual({ type: GitActionError, message: "Could not fetch main. Check Git access and retry." });
	});

	it("cannot tell the reach of a repository with 404 in its path when the connection is refused", async () => {
		const origin = `http://127.0.0.1:${await closedPort()}`;
		expect(await gitReach(`${origin}/acme/repo-404.git`, tokenCredential(origin))).toBe(undefined);
	});

	it("reports a repository out of reach when the host answers 401", async () => {
		server = await startGitHttpServer({ tls: false });
		const url = server.addRepo("acme", { kind: "reject-401" });
		expect(await gitReach(url, tokenCredential(new URL(url).origin))).toBe(false);
	});
});

describe("ssh with a core.sshCommand", () => {
	const URL_ = "git@example.com:acme/shop.git";
	let bare: string;
	let log: string;

	/** An ssh stand-in: logs `label` and serves the local bare repo with the service git asked for. */
	const sshScript = (label: string, serves: boolean) => {
		const path = join(root, `ssh-${label}.sh`);
		script(
			path,
			serves
				? [
						'for a; do last=$a; done',
						'case "$last" in',
						`git-upload-pack*) echo ${label} >> "${slash(log)}"; exec git upload-pack "${bare}" ;;`,
						`git-receive-pack*) echo ${label} >> "${slash(log)}"; exec git receive-pack "${bare}" ;;`,
						"esac",
						"exit 1",
					].join("\n")
				: `echo ${label} >> "${slash(log)}"\nexit 1`,
		);
		return `sh "${slash(path)}"`;
	};
	const used = () =>
		existsSync(log) ? [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))] : [];

	beforeEach(() => {
		log = join(root, "ssh.log");
		bare = slash(join(root, "ssh.git"));
		git("init", "-q", "--bare", "-b", "main", bare);
		git("push", "-q", bare, "main");
		git("remote", "add", "origin", URL_);
	});

	/** The person's choice for this checkout, in its own config or through an includeIf in the global one. */
	const selected = {
		"the repo's own config": () => {
			git("config", "--global", "core.sshCommand", sshScript("global", false));
			git("config", "core.sshCommand", sshScript("repo", true));
		},
		"an includeIf gitdir rule": () => {
			const included = slash(join(root, "included.gitconfig"));
			git("config", "--global", "core.sshCommand", sshScript("global", false));
			git("config", "--file", included, "core.sshCommand", sshScript("repo", true));
			const condition = process.platform === "win32" ? "gitdir/i" : "gitdir";
			git("config", "--global", `includeIf.${condition}:${slash(realpathSync.native(repo))}/.path`, included);
		},
	};
	const operations = {
		pushHead: async () => {
			const sha = commit(repo, "c.txt", "c\n");
			await pushHead(repo, URL_, "feat", sha, MACHINE_CREDENTIAL);
			expect(remoteTip(bare, "feat")).toBe(sha);
		},
		fetchHead: async () => {
			expect(await fetchHead(repo, "main")).toEqual({ ok: true });
		},
	};
	const cases: { from: keyof typeof selected; operation: keyof typeof operations }[] = [
		{ from: "the repo's own config", operation: "pushHead" },
		{ from: "the repo's own config", operation: "fetchHead" },
		{ from: "an includeIf gitdir rule", operation: "pushHead" },
	];

	it.each(cases)("$operation uses the script chosen by $from", async ({ from, operation }) => {
		selected[from]();
		const failed = await operations[operation]().then(
			() => null,
			(e: Error) => e,
		);
		// The log first: it names the script that ran even when the operation failed.
		expect(used()).toEqual(["repo"]);
		expect(failed).toBe(null);
	});

	it("gitReach of a folder reaches the host with the script the folder's own config names", async () => {
		selected["the repo's own config"]();
		const reach = await gitReach(URL_, MACHINE_CREDENTIAL, repo);
		expect(used()).toEqual(["repo"]);
		expect(reach).toBe(true);
	});
});

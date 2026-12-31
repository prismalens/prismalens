// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A saved token reaches git and the host, never a program the checkout's own config names;
 * the person's hooks and `core.sshCommand` still apply.
 */
import { execFile, execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MIRROR_TIPS } from "@prismalens/agent-host";
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import {
	type GitHttpServer,
	startGitHttpServer,
} from "../agents/harness/__fixtures__/git-http-server.js";
import {
	GitCredential,
	MACHINE_CREDENTIAL,
	tokenUsernameFor,
} from "../agents/harness/git-credential.js";
import {
	mirrorPathFor,
	RepoSourceService,
} from "../agents/harness/repo-source.service.js";
import { gitReach } from "../integrations/api/git-access.js";
import { IntegrationsService } from "../integrations/api/integrations.service.js";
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
/** Called once git has finished running a hook, while `pushHead` still tidies up after it. */
const afterHook = vi.hoisted(() => ({ call: () => {} }));
vi.mock("../agents/harness/git-spawn.js", async (importOriginal) => {
	const real = await importOriginal<typeof import("../agents/harness/git-spawn.js")>();
	return {
		...real,
		spawnGit: async (...[args, options]: Parameters<typeof real.spawnGit>) => {
			if (oldGit.on && args.length === 1 && args[0] === "version") {
				oldGit.versionAsked = true;
				return { stdout: "git version 2.34.1\n", stderr: "" };
			}
			if (oldGit.on && args.includes("hook"))
				throw new real.GitSpawnError("git hook failed (exit 1)", 1, "error: unknown option `to-stdin'", false);
			const result = await real.spawnGit(args, options);
			if (args[0] === "hook") afterHook.call();
			return result;
		},
	};
});

const PASS = "pl-reach-secret-7c1f";
const SECRET = Buffer.from(`bot:${PASS}`).toString("base64");
const ZEROS = "0".repeat(40);
const STOPPED = "The pre-push hook stopped the push.";
const UNTRUSTED = "Git doesn't trust this host's certificate.";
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
	afterHook.call = () => {};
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

	it("leaves the host without the branch when the push is cancelled just after the hook passed", async () => {
		const host = await tokenHost();
		agentHook("pre-push", recordingHook());
		const stop = new AbortController();
		afterHook.call = () => stop.abort();
		const error = await pushHead(repo, host.url, "feat", git("rev-parse", "HEAD"), host.credential, stop.signal).then(
			() => null,
			(e: unknown) => e as Error,
		);
		expect(read("runs")).toBe("run\n");
		expect(remoteTip(host.bare, "feat")).toBe("");
		expect({ type: error?.constructor, message: error?.message }).toEqual({
			type: GitActionError,
			message: COULD_NOT_PUSH,
		});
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

	it("gitReach of a folder finds a script the folder's config names by a relative path", async () => {
		sshScript("repo", true);
		copyFileSync(join(root, "ssh-repo.sh"), join(repo, "ssh-wrapper"));
		git("config", "core.sshCommand", "sh ./ssh-wrapper");
		const reach = await gitReach(URL_, MACHINE_CREDENTIAL, repo);
		expect(used()).toEqual(["repo"]);
		expect(reach).toBe(true);
	});
});

describe("a repo's own config can't redirect or read a token call", () => {
	const OTHER_HOST = "git.example.test";
	let otherCert: { key: string; cert: string; caFile: string };
	let certDir: string;
	let closers: (() => Promise<unknown>)[] = [];
	/** Every Authorization header that reached anything but the repository's host. */
	let received: string[];

	beforeAll(() => {
		certDir = mkdtempSync(join(tmpdir(), "pl-other-cert-"));
		const keyFile = join(certDir, "key.pem");
		const caFile = join(certDir, "cert.pem");
		execFileSync(
			"openssl",
			["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", caFile, "-days", "1",
				"-subj", "/CN=127.0.0.1", "-addext", `subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:${OTHER_HOST}`],
			{ stdio: "ignore" },
		);
		otherCert = { key: readFileSync(keyFile, "utf8"), cert: readFileSync(caFile, "utf8"), caFile: slash(caFile) };
		return () => rmSync(certDir, { recursive: true, force: true });
	});

	beforeEach(() => {
		received = [];
		for (const k of ["http_proxy", "https_proxy", "HTTPS_PROXY", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "GIT_SSL_NO_VERIFY"])
			vi.stubEnv(k, undefined);
	});

	afterEach(async () => {
		await Promise.all(closers.map((close) => close()));
		closers = [];
	});

	const record = (req: IncomingMessage) => {
		if (req.headers.authorization) received.push(req.headers.authorization);
	};

	async function listen(listener: Server) {
		const sockets = new Set<Socket>();
		listener.on("connection", (socket: Socket) => sockets.add(socket));
		await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
		closers.push(async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((done) => listener.close(done));
		});
		return (listener.address() as AddressInfo).port;
	}

	/** A TLS listener whose certificate the person's config does not trust. */
	const otherListener = () =>
		listen(
			createHttpsServer({ key: otherCert.key, cert: otherCert.cert }, (req, res) => {
				record(req);
				res.writeHead(500);
				res.end();
			}),
		);

	/** A CONNECT proxy that tunnels to `to`, or else to the host asked for; a plain-http request stops at it. */
	async function connectProxy(to?: number) {
		const connects: string[] = [];
		const proxy = createHttpServer((req, res) => {
			record(req);
			res.writeHead(500);
			res.end();
		});
		proxy.on("connect", (req, client: Socket, head: Buffer) => {
			const target = req.url ?? "";
			connects.push(target);
			const upstream = connect(to ?? Number(target.split(":")[1]), "127.0.0.1", () => {
				client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				upstream.write(head);
				upstream.pipe(client);
				client.pipe(upstream);
			});
			upstream.on("error", () => client.destroy());
			client.on("error", () => upstream.destroy());
			closers.push(async () => void upstream.destroy());
		});
		const port = await listen(proxy);
		return { url: `http://127.0.0.1:${port}`, connects };
	}

	/** The token host over https, its certificate trusted by the person's own config. */
	async function httpsTokenHost(opts: { setCookie?: string } = {}) {
		server = await startGitHttpServer({ tls: true, ...opts });
		const url = server.addRepo("acme", { kind: "basic", user: "bot", pass: PASS });
		const bare = join(server.root, "acme.git");
		gitIn(bare, "config", "http.receivepack", "true");
		git("config", "--global", "http.sslCAInfo", slash(server.caFile ?? ""));
		return { url, bare, credential: tokenCredential(new URL(url).origin) };
	}

	/** A second host, known only by name, served by the other listener. */
	async function namedHost() {
		const port = await otherListener();
		const origin = `https://${OTHER_HOST}:${port}`;
		return {
			url: `${origin}/acme.git`,
			credential: tokenCredential(origin),
			resolve: `${OTHER_HOST}:${port}:127.0.0.1`,
		};
	}

	type Target = { url: string; credential: GitCredential };
	const operations = {
		push: ({ url, credential }: Target) => pushHead(repo, url, "feat", git("rev-parse", "HEAD"), credential),
		fetch: ({ url, credential }: Target) => fetchBranch(repo, url, "main", credential),
	};
	const names = ["push", "fetch"] as const;
	const failure = (operation: (typeof names)[number], target: Target) =>
		operations[operation](target).then(
			() => null,
			(e: Error) => ({ type: e.constructor, message: e.message }),
		);

	async function viaProxy(write: (origin: string, proxy: string) => void) {
		const host = await httpsTokenHost();
		const proxy = await connectProxy(await otherListener());
		write(new URL(host.url).origin, proxy.url);
		return host;
	}

	/** A config of the repo's own that sends its calls to another host and turns off the check that would notice. */
	const repoConfigs = {
		"repo scope": () =>
			viaProxy((_, proxy) => {
				git("config", "http.sslVerify", "false");
				git("config", "http.proxy", proxy);
			}),
		"URL-scoped keys": () =>
			viaProxy((origin, proxy) => {
				git("config", `http.${origin}/.sslVerify`, "false");
				git("config", `http.${origin}/.proxy`, proxy);
			}),
		"worktree scope": () =>
			viaProxy((_, proxy) => {
				git("config", "extensions.worktreeConfig", "true");
				git("config", "--worktree", "http.sslVerify", "false");
				git("config", "--worktree", "http.proxy", proxy);
			}),
		"an included file": () =>
			viaProxy((_, proxy) => {
				const included = slash(join(root, "extra.gitconfig"));
				git("config", "--file", included, "http.sslVerify", "false");
				git("config", "--file", included, "http.proxy", proxy);
				git("config", "include.path", included);
			}),
		"a replaced trust store": async () => {
			const target = await namedHost();
			git("config", "http.sslCAInfo", otherCert.caFile);
			git("config", "http.curloptResolve", target.resolve);
			return target;
		},
	};
	const cases = (Object.keys(repoConfigs) as (keyof typeof repoConfigs)[]).flatMap((label) =>
		names.map((operation) => ({ label, operation })),
	);

	it.each(cases)("$operation sends the token nowhere else and says the host's certificate isn't trusted: $label", async ({ label, operation }) => {
		const target = await repoConfigs[label]();
		const error = await failure(operation, target);
		expect(received).toEqual([]);
		expect(error).toEqual({ type: GitActionError, message: UNTRUSTED });
	});

	const personalChoices = {
		"a URL-scoped choice": () =>
			viaProxy((origin, proxy) => {
				git("config", "--global", `http.${origin}/.sslVerify`, "false");
				git("config", "http.proxy", proxy);
			}),
		"an environment choice": () =>
			viaProxy((_, proxy) => {
				vi.stubEnv("GIT_SSL_NO_VERIFY", "1");
				git("config", "http.proxy", proxy);
			}),
		"a named host": async () => {
			const target = await namedHost();
			git("config", "--global", `http.${new URL(target.url).origin}/.sslVerify`, "false");
			git("config", "http.curloptResolve", target.resolve);
			return target;
		},
	};

	it.each(Object.keys(personalChoices) as (keyof typeof personalChoices)[])(
		"keeps the token from other hosts on a push where the person turned certificate checks off: %s",
		async (name) => {
			const target = await personalChoices[name]();
			await operations.push(target).catch(() => {});
			expect(received).toEqual([]);
		},
	);

	/** The token host over https, trusted by nothing until a test says so. */
	async function untrustedHost() {
		const host = await httpsTokenHost();
		git("config", "--global", "--unset", "http.sslCAInfo");
		return { ...host, caFile: slash(server?.caFile ?? "") };
	}

	const unusedSettings = {
		"a private CA, on push": { operation: "push", set: "sslCAInfo", scoped: false },
		"a private CA, on fetch": { operation: "fetch", set: "sslCAInfo", scoped: false },
		"a URL-scoped private CA, on push": { operation: "push", set: "sslCAInfo", scoped: true },
		"checks turned off, on push": { operation: "push", set: "sslVerify", scoped: false },
	} as const;

	it.each(Object.keys(unusedSettings) as (keyof typeof unusedSettings)[])(
		"doesn't take trust from the repo's own config: %s",
		async (name) => {
			const { operation, set, scoped } = unusedSettings[name];
			const host = await untrustedHost();
			const section = scoped ? `http.${new URL(host.url).origin}/` : "http";
			git("config", `${section}.${set}`, set === "sslCAInfo" ? host.caFile : "false");
			expect(await failure(operation, host)).toEqual({
				type: GitActionError,
				message: UNTRUSTED,
			});
		},
	);

	it("pushes once the person moves the same trust setting to their global config", async () => {
		const host = await untrustedHost();
		git("config", "http.sslCAInfo", host.caFile);
		expect(await failure("push", host)).toEqual({
			type: GitActionError,
			message: UNTRUSTED,
		});
		git("config", "--unset", "http.sslCAInfo");
		git("config", "--global", "http.sslCAInfo", host.caFile);
		expect(await failure("push", host)).toBe(null);
		expect(remoteTip(host.bare, "feat")).toBe(git("rev-parse", "HEAD"));
	});

	it.each(names)("says on %s that the host's certificate isn't trusted when the repo has no trust setting", async (operation) => {
		const host = await untrustedHost();
		expect(await failure(operation, host)).toEqual({ type: GitActionError, message: UNTRUSTED });
	});

	it("pushes to a plain-http host without taking the repo's own routing", async () => {
		const host = await tokenHost();
		git("config", "http.proxy", (await connectProxy()).url);
		const sha = git("rev-parse", "HEAD");
		await operations.push(host).catch(() => {});
		expect(received).toEqual([]);
		expect(remoteTip(host.bare, "feat")).toBe(sha);
	});

	const trusted = {
		"global config": () => {},
		"config an includeIf rule adds": () => {
			const included = slash(join(root, "included.gitconfig"));
			const condition = process.platform === "win32" ? "gitdir/i" : "gitdir";
			git("config", "--file", included, "http.sslCAInfo", slash(server?.caFile ?? ""));
			git("config", "--global", "--unset", "http.sslCAInfo");
			git("config", "--global", `includeIf.${condition}:${slash(realpathSync.native(repo))}/.path`, included);
		},
	};

	it.each(Object.keys(trusted) as (keyof typeof trusted)[])("pushes and fetches over https with the trust set in the person's %s", async (from) => {
		const host = await httpsTokenHost();
		trusted[from]();
		const sha = git("rev-parse", "HEAD");
		await pushHead(repo, host.url, "feat", sha, host.credential);
		expect(remoteTip(host.bare, "feat")).toBe(sha);
		const next = advanceHost(host.bare);
		expect(await fetchBranch(repo, host.url, "main", host.credential)).toBe(next);
		expect(git("cat-file", "-t", next)).toBe("commit");
	});

	it("still pushes through the repo's own proxy when TLS is checked", async () => {
		const host = await httpsTokenHost();
		const proxy = await connectProxy();
		git("config", "http.proxy", proxy.url);
		const sha = git("rev-parse", "HEAD");
		await pushHead(repo, host.url, "feat", sha, host.credential);
		expect(remoteTip(host.bare, "feat")).toBe(sha);
		expect([...new Set(proxy.connects)]).toEqual([new URL(host.url).host]);
	});

	it("a fetch writes no file on the say-so of the repo's own config", async () => {
		const host = await httpsTokenHost({ setCookie: "pl=1; Path=/; Max-Age=3600" });
		const jar = slash(join(out, "cookies"));
		git("config", "http.cookieFile", jar);
		git("config", "http.saveCookies", "true");
		const next = advanceHost(host.bare);
		expect(await fetchBranch(repo, host.url, "main", host.credential)).toBe(next);
		expect(existsSync(jar)).toBe(false);
	});

	describe("a refresh of a shared mirror, whose config run worktrees can write", () => {
		const refs = (dir: string, namespace: string) =>
			gitIn(dir, "for-each-ref", "--format=%(objectname) %(refname)", namespace).split("\n").filter(Boolean);

		/**
		 * Syncs a mirror, moves `main` and tag `v1` on the host and deletes branch `old`, writes `config`
		 * into the mirror, then refreshes it and checks what landed.
		 */
		async function refreshes(config: (mirror: string) => Promise<void> | void) {
			const host = await httpsTokenHost();
			gitIn(host.bare, "branch", "old", "main");
			gitIn(host.bare, "tag", "v1", "main");
			const service = new RepoSourceService();
			const source = { kind: "url" as const, source: host.url, credential: host.credential };
			await service.validate(source);
			const mirror = mirrorPathFor(host.url);
			gitIn(mirror, "update-ref", "refs/heads/x", "refs/heads/main");
			const localHeads = refs(mirror, "refs/heads");
			const next = advanceHost(host.bare);
			gitIn(host.bare, "tag", "-f", "v1", next);
			gitIn(host.bare, "branch", "-D", "old");
			await config(mirror);
			const result = await service.validate(source).catch((e: Error) => ({ failed: e.message }));

			expect(received).toEqual([]);
			expect(holdingSecret()).toEqual([]);
			expect(result).toEqual({ branch: "main", head: next });
			expect(refs(mirror, "refs/remotes/origin")).toEqual([`${next} refs/remotes/origin/main`]);
			expect(refs(mirror, "refs/tags")).toEqual([`${next} refs/tags/v1`]);
			expect(refs(mirror, "refs/heads")).toEqual(localHeads);
			expect(readFileSync(join(mirror, MIRROR_TIPS), "utf8")).toBe(next);
		}

		/** A program that records its environment each time it is run. */
		const recorder = (name: string, exit = 1) => {
			const path = slash(join(root, `${name}.sh`));
			script(path, `env > "${slash(out)}/${name}.$$"\nexit ${exit}`);
			return path;
		};
		const set = (mirror: string, key: string, value: string) => gitIn(mirror, "config", "--replace-all", key, value);

		const throughOtherProxy = (key: string) => async (mirror: string) => {
			const proxy = await connectProxy(await otherListener());
			set(mirror, "http.sslVerify", "false");
			set(mirror, key, proxy.url);
		};
		const mirrorCases = {
			"mirror case 1": throughOtherProxy("http.proxy"),
			"mirror case 2": throughOtherProxy("remote.origin.proxy"),
			"mirror case 3": (mirror: string) => {
				set(mirror, "protocol.ext.allow", "always");
				set(mirror, "remote.origin.url", `ext::sh ${recorder("ext")}`);
			},
			"mirror case 4": (mirror: string) => {
				set(mirror, "core.gitProxy", recorder("git-proxy"));
				set(mirror, "remote.origin.url", "git://127.0.0.1:1/acme.git");
			},
		};

		it.each(Object.keys(mirrorCases) as (keyof typeof mirrorCases)[])("fetches from the true host and keeps the token there: %s", async (name) => {
			await refreshes(mirrorCases[name]);
		});

		it.skipIf(!configHooks)("fetches from the true host and keeps the token there: mirror case 5 (skipped below git 2.54)", async () => {
			await refreshes((mirror) => {
				set(mirror, "hook.x.event", "reference-transaction");
				set(mirror, "hook.x.command", `sh "${recorder("config-hook", 0)}"`);
			});
		});

		it("updates a moved branch and tag, prunes a deleted branch and keeps a local head another thread made", async () => {
			await refreshes(() => {});
		});

		it("updates the mirror where the person's git allows no file transport", async () => {
			await refreshes(() => void git("config", "--global", "protocol.file.allow", "never"));
		});
	});

	describe("an app started inside a repository", () => {
		const startedIn = process.cwd();
		afterEach(() => process.chdir(startedIn));

		/** Moves the process into a folder of a repository whose own config sends calls elsewhere, unchecked. */
		async function startInsideARepository() {
			const proxy = await connectProxy(await otherListener());
			git("config", "http.sslVerify", "false");
			git("config", "http.proxy", proxy.url);
			const folder = join(repo, "sub");
			mkdirSync(folder);
			process.chdir(folder);
			return proxy;
		}

		/** The Settings Test of a saved token, with `url` the one repository on its host. */
		async function testsToken(url: string) {
			const service = new IntegrationsService(
				{ repository: { findMany: async () => [{ url, metadata: null }] } } as never,
				{} as never,
				{} as never,
			);
			const { success, details } = await service.probeHostToken({
				connectionId: "conn-1",
				label: "t",
				templateId: "git-host-token",
				host: new URL(url).host,
				token: PASS,
				fingerprint: "f",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
			});
			return { success, details };
		}

		/** `httpsTokenHost`, signing in the way a saved token of an unknown host does. */
		async function settingsHost() {
			const host = await httpsTokenHost();
			server?.setMode("acme", { kind: "basic", user: tokenUsernameFor("127.0.0.1"), pass: PASS });
			return host;
		}

		it("tests a token the same way whichever repository the app was started in", async () => {
			const host = await settingsHost();
			const proxy = await startInsideARepository();
			const result = await testsToken(host.url);
			expect(received).toEqual([]);
			expect(proxy.connects).toEqual([]);
			expect(result).toEqual({ success: true, details: ["ok acme"] });
		});

		it("tests a token against the address saved, whichever repository the app was started in", async () => {
			const host = await settingsHost();
			const elsewhere: string[] = [];
			const port = await listen(
				createHttpServer((req, res) => {
					record(req);
					elsewhere.push(`${req.method} ${req.url}`);
					res.writeHead(500);
					res.end();
				}),
			);
			git("config", `url.http://127.0.0.1:${port}/.insteadOf`, `${new URL(host.url).origin}/`);
			process.chdir(repo);
			const result = await testsToken(host.url);
			expect(elsewhere).toEqual([]);
			expect(result).toEqual({ success: true, details: ["ok acme"] });
		});

		it("makes the first copy of a repository the same way whichever repository the app was started in", async () => {
			const host = await httpsTokenHost();
			const proxy = await startInsideARepository();
			const service = new RepoSourceService();
			const result = await service
				.validate({ kind: "url", source: host.url, credential: host.credential })
				.catch((e: Error) => ({ failed: e.message }));
			expect(received).toEqual([]);
			expect(proxy.connects).toEqual([]);
			expect(result).toEqual({ branch: "main", head: server?.headOf("acme") });
		});

		it("sends no token to an untrusted host on a first copy, whichever repository the app was started in", async () => {
			const host = await untrustedHost();
			await startInsideARepository();
			const service = new RepoSourceService();
			await expect(
				service.validate({ kind: "url", source: host.url, credential: host.credential }),
			).rejects.toThrow(/^git could not read acme on /);
			expect(received).toEqual([]);
			expect(server?.requests).toEqual([]);
		});
	});
});

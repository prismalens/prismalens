// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitFailure } from "../../core/harness/git-failure.js";
import { GitSpawnError } from "../../core/harness/git-spawn.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { PullRequestsService } from "../threads/pull-requests.service.js";
import { HostRepositoriesService, HostListingError } from "./host-repositories.service.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import { GitCredentialService, type GitRepoRef } from "./git-credential.service.js";
import type { IntegrationsService } from "./integrations.service.js";

vi.unmock("./git-access.js");
vi.mock("../../core/harness/git-spawn.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../core/harness/git-spawn.js")>();
	return {
		...actual,
		gitConfigRead: vi.fn(),
		spawnGit: vi.fn(),
		effectiveGitUrl: vi.fn(async (url: string) => url),
	};
});
const { spawnGit, gitConfigRead } = await import("../../core/harness/git-spawn.js");

vi.setConfig({ testTimeout: 10_000 });

const SCRIPT_UNIX = `#!/bin/sh
me="$0"; joined="$*"
echo "$joined" >> "$me.log"
[ -f "$me.cfg" ] || exit 1
while IFS='|' read -r match code out; do
  case "$joined" in *"$match"*) printf '%b' "$out"; exit "$code";; esac
done < "$me.cfg"
exit 1
`;
const SOURCE_WIN = `using System;using System.IO;
class P{static int Main(string[] a){
string me=System.Reflection.Assembly.GetExecutingAssembly().Location;
string j=string.Join(" ",a);
File.AppendAllText(me+".log",j+"\\n");
if(!File.Exists(me+".cfg"))return 1;
foreach(var l in File.ReadAllLines(me+".cfg")){var p=l.Split(new[]{'|'},3);
if(j.Contains(p[0])){Console.Out.Write(p[2].Replace("\\\\n","\\n"));return int.Parse(p[1]);}}
return 1;}}`;

/** A scratch dir of fake `gh` and `glab` programs: each answers from `<name>.cfg` lines `argsSubstring|exitCode|stdout` and logs its args to `<name>.log`. */
const bin = { dir: "", home: "" };
function fixture() {
	bin.home = mkdtempSync(join(tmpdir(), "git-access-"));
	bin.dir = join(bin.home, "bin");
	mkdirSync(bin.dir);
	if (process.platform === "win32") {
		const src = join(bin.home, "fake.cs");
		writeFileSync(src, SOURCE_WIN);
		const csc = join(process.env.windir ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
		const first = join(bin.dir, "gh.exe");
		execFileSync(csc, ["/nologo", "/noconfig", `/out:${first}`, src], {
			windowsHide: true,
			timeout: 60_000,
		});
		copyFileSync(first, join(bin.dir, "glab.exe"));
		copyFileSync(first, join(bin.dir, "twg.exe"));
	} else {
		for (const name of ["gh", "glab", "twg"]) {
			writeFileSync(join(bin.dir, name), SCRIPT_UNIX);
			chmodSync(join(bin.dir, name), 0o755);
		}
	}
}
const exe = (name: "gh" | "glab" | "twg") => join(bin.dir, process.platform === "win32" ? `${name}.exe` : name);
const cli = (name: "gh" | "glab" | "twg", lines: string[]) => writeFileSync(`${exe(name)}.cfg`, `${lines.join("\n")}\n`);
const calls = (name: "gh" | "glab" | "twg") =>
	existsSync(`${exe(name)}.log`) ? readFileSync(`${exe(name)}.log`, "utf8").trim().split("\n") : [];

const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "TWG_BBC_TOKEN", "GH_HOST", "GITLAB_HOST"];
const GH_REF: GitRepoRef = { sourceKind: "url", url: "https://github.com/owner/repo.git", connectionId: null, pick: null };
const GL_REF: GitRepoRef = { sourceKind: "url", url: "https://gitlab.com/group/repo.git", connectionId: null, pick: null };

type Reply = { status: number; body?: unknown } | "network";
type Route = Reply | ((auth: string | null) => Reply);
/** Replaces global fetch: answers by exact URL, records every call's URL and Authorization, and fails on any URL not listed. */
const unexpected: string[] = [];
function mockFetch(routes: Record<string, Route>) {
	const seen: { url: string; auth: string | null }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
			const route = routes[url];
			const reply = typeof route === "function" ? route(new Headers(init?.headers).get("authorization")) : route;
			if (!reply) {
				unexpected.push(url);
				throw new Error(`unexpected fetch ${url}`);
			}
			if (reply === "network") throw new TypeError("fetch failed");
			return new Response(JSON.stringify(reply.body ?? {}), {
				status: reply.status,
				headers: { "content-type": "application/json" },
			});
		}),
	);
	return seen;
}

const GH_USER = "https://api.github.com/user";
const GH_REPO = "https://api.github.com/repos/owner/repo";
const BB_REF: GitRepoRef = { sourceKind: "url", url: "https://bitbucket.org/team/repo.git", connectionId: null, pick: null };
const BB_USER = "https://api.bitbucket.org/2.0/user";
const BB_REPO = "https://api.bitbucket.org/2.0/repositories/team/repo";
const GL_USER = "https://gitlab.com/api/v4/user";
const GL_PROJECT = "https://gitlab.com/api/v4/projects/group%2Frepo";
const GH_SSH_REF: GitRepoRef = { sourceKind: "url", url: "git@github.com:owner/repo.git", connectionId: null, pick: null };
const GH_PULLS = "https://api.github.com/repos/owner/repo/pulls";

/** git ls-remote answers per `outcome`; every other git call succeeds empty. */
function gitReads(outcome: "reads" | "refused" | "timeout") {
	vi.mocked(spawnGit).mockImplementation(async (args) => {
		if (args[0] !== "ls-remote") return { stdout: "", stderr: "" };
		if (outcome === "reads") return { stdout: "abc123\tHEAD\n", stderr: "" };
		if (outcome === "timeout") throw new GitSpawnError("git timed out", null, "", true);
		throw new GitSpawnError("git failed", 128, "fatal: Authentication failed", false);
	});
}

describe("GitCredentialService.checkAccess: gh and glab sign-ins", () => {
	let service: GitCredentialService;
	let credentialsService: CredentialsService;
	const fixturePrisma = () => ({connection:{findMany:vi.fn().mockResolvedValue([]), update:vi.fn().mockResolvedValue({})}});
	let prisma: ReturnType<typeof fixturePrisma>;
	const recordGitFailure = vi.fn().mockResolvedValue(undefined);
	const saved: Record<string, string | undefined> = {};

	// A cold .NET compiler took 21 s on hosted Windows. Only setup needs that allowance.
	beforeAll(fixture, process.platform === "win32" ? 65_000 : undefined);
	afterAll(() => rmSync(bin.home, { recursive: true, force: true }));

	beforeEach(() => {
		for (const k of [...TOKEN_VARS, "PATH", "HOME", "GIT_SSH", "GIT_SSH_COMMAND", "GH_CONFIG_DIR", "GLAB_CONFIG_DIR", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL"]) saved[k] = process.env[k];
		for (const k of TOKEN_VARS) delete process.env[k];
		process.env.PATH = bin.dir;
		process.env.GH_CONFIG_DIR = join(bin.home, "gh-config");
		process.env.GLAB_CONFIG_DIR = join(bin.home, "glab-config");
		for (const name of ["gh", "glab", "twg"] as const) rmSync(`${exe(name)}.log`, { force: true }), rmSync(`${exe(name)}.cfg`, { force: true });
		vi.mocked(gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });
		vi.mocked(spawnGit).mockResolvedValue({ stdout: "", stderr: "" });
		unexpected.length = 0;
		recordGitFailure.mockClear();
		prisma = fixturePrisma();
		const key = { get: vi.fn().mockReturnValue("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef") };
		credentialsService = new CredentialsService(key as never);
		service = new GitCredentialService(
			prisma as unknown as PrismaService,
			credentialsService,
			{ recordGitFailure } as unknown as IntegrationsService,
		);
	});

	afterEach(() => {
		expect(unexpected).toEqual([]);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
	});

	it("gh: a signed-in gh gives a bearer credential, and /user names the account (via gh, ready)", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
		});

		const { credential, access } = await service.checkAccess(GH_REF);

		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBe("Bearer gho_fromgh");
		expect(access).toMatchObject({ state: "ready", account: "octocat", via: "gh", canPush: true });
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer gho_fromgh"],
			[GH_REPO, "Bearer gho_fromgh"],
		]);
		expect(calls("gh")).toEqual(["auth token --hostname github.com"]);
	});

	it("glab: a signed-in glab gives a bearer credential, and /user names the account (via glab, ready)", async () => {
		cli("glab", ["token|0|glpat-fromglab\\n"]);
		const seen = mockFetch({
			[GL_USER]: { status: 200, body: { username: "tanuki" } },
			[GL_PROJECT]: { status: 200, body: { permissions: { project_access: { access_level: 30 } } } },
		});

		const { credential, access } = await service.checkAccess(GL_REF);

		expect(credential.authorization("https://gitlab.com/group/repo.git", "bearer")).toBe("Bearer glpat-fromglab");
		expect(access).toMatchObject({ state: "ready", account: "tanuki", via: "glab" });
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GL_USER, "Bearer glpat-fromglab"],
			[GL_PROJECT, "Bearer glpat-fromglab"],
		]);
	});

	it("env before CLI: GH_TOKEN wins, gh is never run, and via is not gh", async () => {
		process.env.GH_TOKEN = "ghp_fromenv";
		cli("gh", ["token|0|gho_fromgh\\n"]);
		mockFetch({
			[GH_USER]: { status: 200, body: { login: "envuser" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
		});

		const { credential, access } = await service.checkAccess(GH_REF);

		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBe("Bearer ghp_fromenv");
		expect(access).toMatchObject({ state: "ready", account: "envuser" });
		expect(access.via).toBe("GH_TOKEN");
		expect(calls("gh")).toEqual([]);
	});

	it("env before CLI on GitLab: GITLAB_TOKEN wins and glab is never run", async () => {
		process.env.GITLAB_TOKEN = "glpat-fromenv";
		cli("glab", ["token|0|glpat-fromglab\\n"]);
		mockFetch({
			[GL_USER]: { status: 200, body: { username: "envtanuki" } },
			[GL_PROJECT]: { status: 200, body: {} },
		});

		const { credential, access } = await service.checkAccess(GL_REF);

		expect(credential.authorization("https://gitlab.com/group/repo.git", "bearer")).toBe("Bearer glpat-fromenv");
		expect(access).toMatchObject({ state: "ready", account: "envtanuki" });
		expect(access.via).toBe("GITLAB_TOKEN");
		expect(calls("glab")).toEqual([]);
	});

	const TWG_GET = "bb repo get --repo team/repo -o json";

	it("env before CLI on Bitbucket: TWG_BBC_TOKEN wins as a bare Bearer, twg is never run, and requests go to api.bitbucket.org only", async () => {
		process.env.TWG_BBC_TOKEN = "bb-fromenv";
		cli("twg", [`${TWG_GET}|0|{"full_name":"team/repo"}`]);
		const seen = mockFetch({
			[BB_USER]: { status: 200, body: { nickname: "envbb" } },
			[BB_REPO]: { status: 200, body: { full_name: "team/repo" } },
		});

		const { credential, access } = await service.checkAccess(BB_REF);

		expect(credential.authorization("https://bitbucket.org/team/repo.git", "bearer")).toBe("Bearer bb-fromenv");
		expect(access).toMatchObject({ state: "ready", via: "TWG_BBC_TOKEN", canRead: true });
		expect(calls("twg")).toEqual([]);
		expect(seen.length).toBeGreaterThan(0);
		expect(seen.every((c) => c.url.startsWith("https://api.bitbucket.org/2.0/") && c.auth === "Bearer bb-fromenv")).toBe(true);
	});

	it("twg has no token export: with no env token the sign-in is `twg bb repo get`, answers ready via twg and sends no HTTP request", async () => {
		cli("twg", [`${TWG_GET}|0|{"full_name":"team/repo"}`]);
		const seen = mockFetch({});

		const { credential, access } = await service.checkAccess(BB_REF);

		expect(access).toMatchObject({ state: "ready", via: "twg", canRead: true });
		expect(calls("twg")).toEqual([TWG_GET]);
		expect(seen).toEqual([]);
		expect(credential.authorization("https://bitbucket.org/team/repo.git", "bearer")).toBeUndefined();
	});

	it.each([
		["unauthorized (exit 77)", `${TWG_GET}|77|`],
		["a missing repository (exit 1)", `${TWG_GET}|1|`],
	])("twg answering %s is not a ready sign-in, and no HTTP request is made", async (_why, line) => {
		cli("twg", [line]);
		const seen = mockFetch({});
		vi.mocked(spawnGit).mockImplementation(async (args) => {
			if (args[0] === "ls-remote") throw new GitSpawnError("git failed", 128, "fatal: could not read Username", false);
			return { stdout: "", stderr: "" };
		});

		const { access } = await service.checkAccess(BB_REF);

		expect(access.state).not.toBe("ready");
		expect(access.via).not.toBe("twg");
		expect(calls("twg")).toEqual([TWG_GET]);
		expect(seen).toEqual([]);
	});

	it("host isolation: GH_TOKEN and GITLAB_TOKEN never reach Bitbucket, and TWG_BBC_TOKEN never reaches GitHub or GitLab", async () => {
		process.env.GH_TOKEN = "ghp_only_github";
		process.env.GITLAB_TOKEN = "glpat-only-gitlab";
		cli("twg", [`${TWG_GET}|0|{"full_name":"team/repo"}`]);
		const bb = mockFetch({});
		const { access: bbAccess } = await service.checkAccess(BB_REF);
		expect(bbAccess).toMatchObject({ state: "ready", via: "twg" });
		expect(bb).toEqual([]);

		delete process.env.GH_TOKEN;
		delete process.env.GITLAB_TOKEN;
		process.env.TWG_BBC_TOKEN = "bb-secret";
		const gh = mockFetch({
			[GH_USER]: { status: 200, body: { login: "u" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
			[GL_USER]: { status: 200, body: { username: "u" } },
			[GL_PROJECT]: { status: 200, body: {} },
		});
		gitReads("refused");
		await service.checkAccess(GH_REF);
		await service.checkAccess(GL_REF);
		expect(gh.map((c) => c.url).every((u) => !u.includes("bitbucket"))).toBe(true);
		expect(gh.map((c) => c.auth)).not.toContain("Bearer bb-secret");
	});

	it("denied: gh account authenticates but the repository is 404, so the answer names the account tried", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});
		gitReads("refused");

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("denied");
		expect(access.account).toBe("octocat");
		expect(access.fix).toContain("octocat");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer gho_fromgh"],
			[GH_REPO, "Bearer gho_fromgh"],
		]);
	});

	it("denied: glab account authenticates but the project is 404, so the answer names the account tried", async () => {
		cli("glab", ["token|0|glpat-fromglab\\n"]);
		const seen = mockFetch({
			[GL_USER]: { status: 200, body: { username: "tanuki" } },
			[GL_PROJECT]: { status: 404, body: { message: "404 Project Not Found" } },
		});
		gitReads("refused");

		const { access } = await service.checkAccess(GL_REF);

		expect(access.state).toBe("denied");
		expect(access.account).toBe("tanuki");
		expect(access.fix).toContain("tanuki");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GL_USER, "Bearer glpat-fromglab"],
			[GL_PROJECT, "Bearer glpat-fromglab"],
		]);
	});

	it("read-only: GitHub permissions.push=false with a readable remote is read-only, can read, cannot push, and the fix says so", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 200, body: { permissions: { admin: false, push: false, pull: true } } },
		});
		vi.mocked(spawnGit).mockImplementation(async (args) => ({
			stdout: args[0] === "ls-remote" ? "abc123\trefs/heads/main\n" : "",
			stderr: "",
		}));

		const { access } = await service.checkAccess(GH_REF);

		expect(access).toMatchObject({ state: "read-only", canRead: true, canPush: false, account: "octocat" });
		expect(access.fix).toContain("can't push");
	});

	it("read-only: GitLab with no project or group access is read-only, can read, cannot push, and the fix says so", async () => {
		cli("glab", ["token|0|glpat-fromglab\\n"]);
		mockFetch({
			[GL_USER]: { status: 200, body: { username: "tanuki" } },
			[GL_PROJECT]: { status: 200, body: { permissions: { project_access: null, group_access: null } } },
		});
		vi.mocked(spawnGit).mockImplementation(async (args) => ({
			stdout: args[0] === "ls-remote" ? "abc123\trefs/heads/main\n" : "",
			stderr: "",
		}));

		const { access } = await service.checkAccess(GL_REF);

		expect(access).toMatchObject({ state: "read-only", canRead: true, canPush: false, account: "tanuki" });
		expect(access.fix).toContain("can't push");
	});

	it("denied: a GitHub 404 after /user says the repository is not found or that account can't see it", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});
		gitReads("refused");

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("denied");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer gho_fromgh"],
			[GH_REPO, "Bearer gho_fromgh"],
		]);
		expect(access.fix).toContain("Repository not found, or octocat can't see it.");
	});

	it("fallback: a GH_TOKEN that cannot see the repository yields to gh's verified account that can, for Git and PRs, never another origin", async () => {
		process.env.GH_TOKEN = "ghp_denied";
		cli("gh", ["token|0|gho_other\\n"]);
		const seen = mockFetch({
			[GH_USER]: (auth) =>
				auth === "Bearer ghp_denied" ? { status: 200, body: { login: "envuser" } } : { status: 200, body: { login: "octocat" } },
			[GH_REPO]: (auth) =>
				auth === "Bearer gho_other" ? { status: 200, body: { permissions: { push: true } } } : { status: 404, body: { message: "Not Found" } },
		});

		gitReads("reads");

		const { credential, access } = await service.checkAccess(GH_REF);

		expect(access).toMatchObject({ state: "ready", account: "octocat", via: "gh", canPush: true });
		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBe("Bearer gho_other");
		expect(credential.apiAuthorization("https://api.github.com/repos/owner/repo/pulls")).toBe("Bearer gho_other");
		expect(credential.authorization("https://evil.example/owner/repo.git", "bearer")).toBeUndefined();
		expect(credential.authorization("https://gitlab.com/group/repo.git", "bearer")).toBeUndefined();
		expect(credential.apiAuthorization("https://gitlab.com/api/v4/projects/group%2Frepo")).toBeUndefined();
		expect(credential.apiAuthorization("https://evil.example/repos/owner/repo/pulls")).toBeUndefined();
		expect(calls("gh")).toEqual(["auth token --hostname github.com"]);
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer ghp_denied"],
			[GH_REPO, "Bearer ghp_denied"],
			[GH_USER, "Bearer gho_other"],
			[GH_REPO, "Bearer gho_other"],
		]);
	});

	it("unknown: a network failure reaching api.github.com is unknown, not signed-out or denied", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({ [GH_USER]: "network" });

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("unknown");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([[GH_USER, "Bearer gho_fromgh"]]);
	});

	it("signed-out: no env token, gh not signed in and git cannot read the remote", async () => {
		cli("gh", ["token|1|"]);
		const seen = mockFetch({});
		vi.mocked(spawnGit).mockImplementation(async (args) => {
			if (args[0] === "ls-remote") throw new GitSpawnError("git failed", 128, "fatal: could not read Username", false);
			return { stdout: "", stderr: "" };
		});

		const { credential, access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("signed-out");
		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBeUndefined();
		expect(seen).toEqual([]);
	});

	it("public: no credential at all and git ls-remote succeeds", async () => {
		cli("gh", ["token|1|"]);
		const seen = mockFetch({});
		vi.mocked(spawnGit).mockImplementation(async (args) => ({
			stdout: args[0] === "ls-remote" ? "abc123\trefs/heads/main\n" : "",
			stderr: "",
		}));

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("public");
		expect(seen).toEqual([]);
	});

	it("unknown API, working Git: a 429 on /user keeps state unknown but canRead true, and withAccess still runs", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({ [GH_USER]: { status: 429, body: { message: "rate limited" } } });
		gitReads("reads");
		const fn = vi.fn(async () => "cloned");

		const { access } = await service.checkAccess(GH_REF);
		const ran = await service.withAccess(GH_REF, fn);

		expect(access).toMatchObject({ state: "unknown", canRead: true });
		expect(ran.result).toBe("cloned");
		expect(fn).toHaveBeenCalledTimes(1);
		expect(seen.map((c) => [c.url, c.auth])).toEqual([[GH_USER, "Bearer gho_fromgh"]]);
	});

	it("public read: an authenticated 404 with anonymous Git working is public and readable, not denied, and runs without that account", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});
		gitReads("reads");
		const fn = vi.fn(async (cred: { authorization(url: string, scheme: "bearer"): string | undefined }) =>
			cred.authorization("https://github.com/owner/repo.git", "bearer"),
		);

		const { access } = await service.checkAccess(GH_REF);
		const ran = await service.withAccess(GH_REF, fn);

		expect(access).toMatchObject({ state: "public", canRead: true });
		expect(access.account).toBeUndefined();
		expect(ran.result).toBeUndefined();
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer gho_fromgh"],
			[GH_REPO, "Bearer gho_fromgh"],
		]);
	});

	it("reads over SSH with the key selected by core.sshCommand without attributing it to the API account that got a 404", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});
		// A separate home forces a fresh config lookup even if another probe cached the default command.
		process.env.HOME = bin.home;
		delete process.env.GIT_SSH;
		delete process.env.GIT_SSH_COMMAND;
		const git = join(bin.dir, process.platform === "win32" ? "git.exe" : "git");
		copyFileSync(exe("gh"), git);
		writeFileSync(
			git + ".cfg",
			"config --get core.sshCommand|0|ssh -i fixture-key\n",
		);
		vi.mocked(spawnGit).mockImplementation(async (args, opts) => {
			if (
				args[0] === "ls-remote" &&
				opts.env.GIT_SSH_COMMAND !==
					"ssh -i fixture-key -o BatchMode=yes -o ConnectTimeout=15"
			)
				throw new GitSpawnError(
					"git failed",
					128,
					"Permission denied (publickey)",
					false,
				);
			return { stdout: "abc123\tHEAD\n", stderr: "" };
		});
		const fn = vi.fn(async () => "cloned");

		const { access, credential } = await service.checkAccess(GH_SSH_REF);
		const ran = await service.withAccess(GH_SSH_REF, fn);

		expect(access).toMatchObject({ state: "signed-out", canRead: true });
		expect(access.account).toBeUndefined();
		expect(credential.display).toMatchObject({
			source: "machine",
			via: "ssh keys",
		});
		expect(ran.result).toBe("cloned");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer gho_fromgh"],
			[GH_REPO, "Bearer gho_fromgh"],
		]);
	});

	it("authenticates the outgoing PR request after a Git timeout", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
			[GH_PULLS]: { status: 200, body: [] },
		});
		gitReads("timeout");
		const { access } = await service.checkAccess(GH_REF);
		expect(access.state).toBe("unknown");
		const prs = new PullRequestsService(
			prisma as unknown as PrismaService,
			service,
			{} as never,
			fetch,
		);
		const request = await prs.requestFn("https://api.github.com", {
			repositoryId: "repo",
			host: "github.com",
			repo: "owner/repo",
			gitUrl: GH_REF.url,
			ref: GH_REF,
		});
		await request("GET", "repos/owner/repo/pulls");
		expect(seen.filter((c) => c.url === GH_PULLS)).toEqual([
			{ url: GH_PULLS, auth: "Bearer gho_fromgh" },
		]);
	});

	function savedToken() {
		prisma.connection.findMany.mockResolvedValue([
			{
				id: "conn-pin",
				label: "Pinned",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "ghp_pinned" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);
	}

	it("reports a saved-token verification timeout as a repository listing failure", async () => {
		savedToken();
		const seen = mockFetch({
			[GH_USER]: () => {
				throw new DOMException("Timed out", "TimeoutError");
			},
		});
		const list = new HostRepositoriesService(service);
		await expect(list.list({ host: "github.com" })).rejects.toEqual(
			new HostListingError("Could not check access. Refresh to try again."),
		);
		expect(seen).toEqual([{ url: GH_USER, auth: "Bearer ghp_pinned" }]);
	});

	it.each(["token-rejected", "unreachable"] as const)(
		"records only credential refusals when the pinned Git operation fails with %s",
		async (code) => {
			savedToken();
			mockFetch({ [GH_USER]: { status: 401 } });
			const failure = new GitFailure(code, "Git read failed");
			const read = vi.fn().mockRejectedValue(failure);
			await expect(
				service.withAccess({ ...GH_REF, pick: "conn-pin" }, read),
			).rejects.toBe(failure);
			expect(read).toHaveBeenCalledTimes(1);
			expect(recordGitFailure.mock.calls).toEqual(
				code === "token-rejected" ? [["conn-pin", failure]] : [],
			);
		},
	);

	it("pinned read-only: a pinned token that can only read never falls through to a writable GH_TOKEN", async () => {
		process.env.GH_TOKEN = "ghp_writable";
		savedToken();
		const seen = mockFetch({
			[GH_USER]: (auth) => ({ status: 200, body: { login: auth === "Bearer ghp_pinned" ? "pinuser" : "envuser" } }),
			[GH_REPO]: (auth) => ({ status: 200, body: { permissions: { push: auth !== "Bearer ghp_pinned" } } }),
		});
		gitReads("reads");

		const { credential, access } = await service.checkAccess({ ...GH_REF, pick: "conn-pin" });

		expect(access).toMatchObject({ state: "read-only", account: "pinuser", canRead: true, canPush: false });
		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBe("Bearer ghp_pinned");
		expect(seen.map((c) => [c.url, c.auth])).toEqual([
			[GH_USER, "Bearer ghp_pinned"],
			[GH_REPO, "Bearer ghp_pinned"],
		]);
		expect(calls("gh")).toEqual([]);
	});

	it("withAccess: a GH_TOKEN refused at the operation (no-access) retries with gh's sign-in and succeeds, having tried both", async () => {
		process.env.GH_TOKEN = "ghp_refused";
		cli("gh", ["token|0|gho_fromgh\\n"]);
		mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
		});
		gitReads("reads");
		const tried: (string | undefined)[] = [];
		const fn = vi.fn(async (cred: { authorization(url: string, scheme: "bearer"): string | undefined }) => {
			const auth = cred.authorization("https://github.com/owner/repo.git", "bearer");
			tried.push(auth);
			if (auth === "Bearer ghp_refused") throw new GitFailure("no-access", "remote: Repository not found.");
			return "cloned";
		});

		const ran = await service.withAccess(GH_REF, fn);

		expect(ran.result).toBe("cloned");
		expect(tried).toEqual(["Bearer ghp_refused", "Bearer gho_fromgh"]);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(calls("gh")).toEqual(["auth token --hostname github.com"]);
	});

	it("git helper: a GitLab helper's deploy username and password with /user 401 and Git reads working is machine-credentialed and readable", async () => {
		vi.mocked(gitConfigRead).mockImplementation(async (args) => ({
			stdout: args.includes("credential.helper") ? "store\n" : "",
			stderr: "",
		}));
		vi.mocked(spawnGit).mockImplementation(async (args, opts) => {
			if (args[0] === "credential") {
				opts?.onStdoutLine?.("username=gitlab+deploy-token-1");
				opts?.onStdoutLine?.("password=gldt-deploysecret");
				return { stdout: "", stderr: "" };
			}
			return { stdout: args[0] === "ls-remote" ? "abc123\tHEAD\n" : "", stderr: "" };
		});
		const seen = mockFetch({ [GL_USER]: { status: 401, body: { message: "401 Unauthorized" } } });
		const fn = vi.fn(async (cred: { envInput(url: string): unknown }) => cred.envInput(GL_REF.url));

		const { access } = await service.checkAccess(GL_REF);
		const ran = await service.withAccess(GL_REF, fn);

		expect(access.canRead).toBe(true);
		expect(ran.result).toEqual({ source: "machine" });
		expect(ran.credential).toMatchObject({ source: "machine", via: "Git credential helper" });
		expect(seen.map((c) => c.url)).toContain(GL_USER);
		expect(seen.every((c) => c.url === GL_USER)).toBe(true);
	});

	it("expired pin: a pinned token past its expiry blocks Auto env in withAccess and fails as token-expired without running", async () => {
		process.env.GH_TOKEN = "ghp_autoenv";
		prisma.connection.findMany.mockResolvedValue([
			{
				id: "conn-pin",
				label: "Pinned",
				status: "ACTIVE",
				tokenExpiresAt: new Date(Date.now() - 86_400_000),
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "ghp_pinned" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);
		const seen = mockFetch({
			[GH_USER]: { status: 200, body: { login: "envuser" } },
			[GH_REPO]: { status: 200, body: { permissions: { push: true } } },
		});
		gitReads("reads");
		const fn = vi.fn(async () => "cloned");

		await expect(service.withAccess({ ...GH_REF, pick: "conn-pin" }, fn)).rejects.toMatchObject({
			name: "GitFailure",
			code: "token-expired",
		});

		expect(fn).not.toHaveBeenCalled();
		expect(seen.filter((c) => c.auth === "Bearer ghp_autoenv")).toEqual([]);
	});

	it("rate limit: a 429 on /user propagates from remoteCredential instead of reading as signed-out", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		mockFetch({ [GH_USER]: { status: 429, body: { message: "rate limited" } } });
		gitReads("reads");

		await expect(service.remoteCredential(GH_REF)).rejects.toThrow(/rate limit/i);
	});

	it("rewritten host: github.com rewritten by git config to a self-managed host uses the token saved for that host, scoped to it", async () => {
		const SELF = "https://git.corp.example/owner/repo.git";
		vi.mocked(await import("../../core/harness/git-spawn.js").then((m) => m.effectiveGitUrl)).mockImplementation(async () => SELF);
		prisma.connection.findMany.mockResolvedValue([
			{
				id: "conn-self",
				label: "Corp",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "tok_corp" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "git.corp.example" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);
		const seen = mockFetch({});
		gitReads("reads");
		const fn = vi.fn(async (cred: { envInput(url: string): { source: string; scope?: string; authHeader?: string } }) =>
			cred.envInput(GH_REF.url),
		);

		const ran = await service.withAccess(GH_REF, fn);

		expect(ran.result).toMatchObject({ source: "connection", scope: "https://git.corp.example" });
		expect(ran.result.authHeader).toContain(Buffer.from("oauth2:tok_corp").toString("base64"));
		expect(ran.credential).toMatchObject({ source: "connection", connectionId: "conn-self" });
		expect(seen.filter((c) => c.url.startsWith("https://api.github.com"))).toEqual([]);
	});

	it("local: a folder source needs no sign-in and runs no CLI", async () => {
		mockFetch({});

		const { access } = await service.checkAccess({
			sourceKind: "folder",
			url: join(tmpdir(), "somewhere"),
			connectionId: null,
			pick: null,
		});

		expect(access.state).toBe("local");
		expect(calls("gh")).toEqual([]);
		expect(calls("glab")).toEqual([]);
	});
});

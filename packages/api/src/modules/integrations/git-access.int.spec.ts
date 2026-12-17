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
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GitSpawnError } from "../../core/harness/git-spawn.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import { GitCredentialService, type GitRepoRef } from "./git-credential.service.js";
import type { IntegrationsService } from "./integrations.service.js";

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
		execFileSync(csc, ["/nologo", `/out:${first}`, src],{windowsHide:true});
		copyFileSync(first, join(bin.dir, "glab.exe"));
	} else {
		for (const name of ["gh", "glab"]) {
			writeFileSync(join(bin.dir, name), SCRIPT_UNIX);
			chmodSync(join(bin.dir, name), 0o755);
		}
	}
}
const exe = (name: "gh" | "glab") => join(bin.dir, process.platform === "win32" ? `${name}.exe` : name);
const cli = (name: "gh" | "glab", lines: string[]) => writeFileSync(`${exe(name)}.cfg`, `${lines.join("\n")}\n`);
const calls = (name: "gh" | "glab") =>
	existsSync(`${exe(name)}.log`) ? readFileSync(`${exe(name)}.log`, "utf8").trim().split("\n") : [];

const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "GH_HOST", "GITLAB_HOST"];
const GH_REF: GitRepoRef = { sourceKind: "url", url: "https://github.com/owner/repo.git", connectionId: null, pick: null };
const GL_REF: GitRepoRef = { sourceKind: "url", url: "https://gitlab.com/group/repo.git", connectionId: null, pick: null };

type Reply = { status: number; body?: unknown } | "network";
type Route = Reply | ((auth: string | null) => Reply);
/** Replaces global fetch: answers by exact URL, records every call's URL and Authorization, and fails on any URL not listed. */
function mockFetch(routes: Record<string, Route>) {
	const seen: { url: string; auth: string | null }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
			const route = routes[url];
			const reply = typeof route === "function" ? route(new Headers(init?.headers).get("authorization")) : route;
			if (!reply) throw new Error(`unexpected fetch ${url}`);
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
const GL_USER = "https://gitlab.com/api/v4/user";
const GL_PROJECT = "https://gitlab.com/api/v4/projects/group%2Frepo";

describe("GitCredentialService.checkAccess: gh and glab sign-ins", () => {
	let service: GitCredentialService;
	const saved: Record<string, string | undefined> = {};

	beforeAll(fixture);
	afterAll(() => rmSync(bin.home, { recursive: true, force: true }));

	beforeEach(() => {
		for (const k of [...TOKEN_VARS, "PATH", "GH_CONFIG_DIR", "GLAB_CONFIG_DIR", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL"]) saved[k] = process.env[k];
		for (const k of TOKEN_VARS) delete process.env[k];
		process.env.PATH = `${bin.dir}${delimiter}${process.env.PATH ?? ""}`;
		process.env.GH_CONFIG_DIR = join(bin.home, "gh-config");
		process.env.GLAB_CONFIG_DIR = join(bin.home, "glab-config");
		for (const name of ["gh", "glab"] as const) rmSync(`${exe(name)}.log`, { force: true }), rmSync(`${exe(name)}.cfg`, { force: true });
		vi.mocked(gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });
		vi.mocked(spawnGit).mockResolvedValue({ stdout: "", stderr: "" });
		const prisma = {
			connection: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
			repository: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
		};
		const key = { get: vi.fn().mockReturnValue("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef") };
		service = new GitCredentialService(
			prisma as unknown as PrismaService,
			new CredentialsService(key as never),
			{ recordGitFailure: vi.fn() } as unknown as IntegrationsService,
		);
	});

	afterEach(() => {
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

	it("denied: gh account authenticates but the repository is 404, so the answer names the account tried", async () => {
		cli("gh", ["token|0|gho_fromgh\\n"]);
		mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("denied");
		expect(access.account).toBe("octocat");
		expect(access.fix).toContain("octocat");
	});

	it("denied: glab account authenticates but the project is 404, so the answer names the account tried", async () => {
		cli("glab", ["token|0|glpat-fromglab\\n"]);
		mockFetch({
			[GL_USER]: { status: 200, body: { username: "tanuki" } },
			[GL_PROJECT]: { status: 404, body: { message: "404 Project Not Found" } },
		});

		const { access } = await service.checkAccess(GL_REF);

		expect(access.state).toBe("denied");
		expect(access.account).toBe("tanuki");
		expect(access.fix).toContain("tanuki");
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
		mockFetch({
			[GH_USER]: { status: 200, body: { login: "octocat" } },
			[GH_REPO]: { status: 404, body: { message: "Not Found" } },
		});

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("denied");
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
		mockFetch({ [GH_USER]: "network", [GH_REPO]: "network" });

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("unknown");
	});

	it("signed-out: no env token, gh not signed in and git cannot read the remote", async () => {
		cli("gh", ["token|1|"]);
		mockFetch({});
		vi.mocked(spawnGit).mockImplementation(async (args) => {
			if (args[0] === "ls-remote") throw new GitSpawnError("git failed", 128, "fatal: could not read Username", false);
			return { stdout: "", stderr: "" };
		});

		const { credential, access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("signed-out");
		expect(credential.authorization("https://github.com/owner/repo.git", "bearer")).toBeUndefined();
	});

	it("public: no credential at all and git ls-remote succeeds", async () => {
		cli("gh", ["token|1|"]);
		mockFetch({ [GH_REPO]: { status: 200, body: {} } });
		vi.mocked(spawnGit).mockImplementation(async (args) => ({
			stdout: args[0] === "ls-remote" ? "abc123\trefs/heads/main\n" : "",
			stderr: "",
		}));

		const { access } = await service.checkAccess(GH_REF);

		expect(access.state).toBe("public");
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

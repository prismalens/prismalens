// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `repositories.runBase` (#1239): the base a run will copy, shown above Home's box before Send.
 * Real database, real git, no doubles for the repository code: a folder answers with its default
 * branch as git knows it (never the stored `defaultBranch`, which is "main" for a folder), a URL
 * project with its `defaultBranch` on the mirror, a plain folder with the folder itself.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 30_000 }); // real git and a migrated database; 3x the slowest expected case, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rb-")));
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "rbh-"));
	process.env.PRISMALENS_HOME = path.join(root, "d");
	process.env.HOME = home;
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	return { root, home };
});

import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { call as orpcCall } from "@orpc/server";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { telemetryStub } from "../../../test/factories/index.js";
import type { RepositoryIconService } from "./repository-icon.service.js";

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { CredentialsService } = await import("../../integrations/api/crypto/credentials.service.js");
const { IntegrationsService } = await import("../../integrations/api/integrations.service.js");
const { GitCredentialService } = await import("../../integrations/api/git-credential.service.js");
const { RepositoriesService } = await import("./repositories.service.js");
const { RepositoriesController } = await import("./repositories.controller.js");
const { RepoSourceService, mirrorPathFor } = await import("../../agents/harness/repo-source.service.js");
const { canonical } = await import("../../threads/dispatch/folder-lock.js");

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
		cwd,
		encoding: "utf8",
	}).trim();

/** A folder repo with one commit on `branch`. */
function folderRepo(name: string, branch: string): string {
	const dir = join(env.root, "w", name);
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", branch);
	writeFileSync(join(dir, "a.txt"), "v1");
	git(dir, "add", "a.txt");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

let prisma: InstanceType<typeof PrismaService>;
let repos: InstanceType<typeof RepositoriesService>;
let gitCreds: InstanceType<typeof GitCredentialService>;
let routes: ReturnType<InstanceType<typeof RepositoriesController>["repositories"]>;

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("../../store/migrator/index.js");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
	const creds = new CredentialsService(new ConfigService({ PRISMALENS_ENCRYPTION_KEY: "0123456789abcdef".repeat(4) }));
	const telemetry = telemetryStub();
	const integrations = new IntegrationsService(prisma, creds, telemetry);
	integrations.onModuleInit();
	gitCreds = new GitCredentialService(prisma, creds, integrations);
	repos = new RepositoriesService(prisma, new RepoSourceService(), gitCreds, telemetry);
	// runBase reads no icon; the controller's second collaborator is never touched.
	routes = new RepositoriesController(repos, {} as RepositoryIconService).repositories();
}, 60_000);

afterAll(async () => {
	await prisma?.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
	rmSync(env.home, { recursive: true, force: true });
});

beforeEach(async () => {
	await prisma.repository.deleteMany({});
});

const runBase = (id: string) => orpcCall(routes.runBase, { id }, { context: { request: {} as Request } });

describe("repositories.runBase (#1239 PR D)", () => {
	it("answers the default branch of a folder on master, though the stored default branch is main", async () => {
		const dir = folderRepo("on-master", "master");
		const added = await repos.addSource({ source: dir });
		expect(added.defaultBranch).toBe("main");

		expect(await runBase(added.id)).toEqual({
			workspace: "worktree",
			branch: "master",
			head: git(dir, "rev-parse", "HEAD"),
			base: { remote: null, branch: "master", fallback: "no_remote" },
			worktrees: [],
		});
	});

	it("stays on master after `git switch -c feat`, and a snapshot taken then is cut from master at the same commit", async () => {
		const dir = folderRepo("switches", "master");
		const added = await repos.addSource({ source: dir });
		const tip = git(dir, "rev-parse", "HEAD");

		git(dir, "switch", "-q", "-c", "feat");
		writeFileSync(join(dir, "b.txt"), "v2");
		git(dir, "add", "b.txt");
		git(dir, "commit", "-q", "-m", "on feat");
		expect(git(dir, "rev-parse", "HEAD")).not.toBe(tip);

		const base = await runBase(added.id);
		expect(base).toEqual({
			workspace: "worktree",
			branch: "master",
			head: tip,
			base: { remote: null, branch: "master", fallback: "no_remote" },
			worktrees: [],
		});

		const snap = await new RepoSourceService().snapshot(
			{ kind: "folder", source: dir },
			join(env.root, "dest", "switches"),
			undefined,
			undefined,
			"run-base-feat",
		);
		expect({ from: snap.from, head: snap.head }).toEqual({ from: base.branch, head: base.head });
	});

	it("answers the remote's default branch as last fetched, and says it was not asked", async () => {
		const upstream = folderRepo("upstream", "develop");
		const dir = join(env.root, "w", "cloned");
		git(env.root, "clone", "-q", upstream, dir);
		const fetched = git(upstream, "rev-parse", "HEAD");
		git(upstream, "commit", "-q", "--allow-empty", "-m", "newer than the clone");
		git(dir, "switch", "-q", "-c", "feat");
		git(dir, "commit", "-q", "--allow-empty", "-m", "on feat");
		const added = await repos.addSource({ source: dir });

		expect(await runBase(added.id)).toEqual({
			workspace: "worktree",
			branch: "develop",
			head: fetched,
			base: { remote: "origin", branch: "develop", fallback: "not_fetched" },
			worktrees: [],
		});
	});

	it("answers branch null and the commit for a detached HEAD when no branch is a known default", async () => {
		const dir = folderRepo("detached", "trunk");
		const added = await repos.addSource({ source: dir });
		const commit = git(dir, "rev-parse", "HEAD");
		git(dir, "checkout", "-q", "--detach");

		expect(await runBase(added.id)).toEqual({
			workspace: "worktree",
			branch: null,
			head: commit,
			base: { remote: null, branch: null, fallback: "no_remote" },
			worktrees: [],
		});
	});

	it("answers the URL project's defaultBranch on its mirror, not the remote's own HEAD branch", async () => {
		const bare = join(env.root, "r.git");
		git(env.root, "init", "-q", "--bare", "-b", "main", bare);
		const work = folderRepo("url-work", "main");
		git(work, "remote", "add", "origin", bare);
		git(work, "push", "-q", "origin", "main");
		git(work, "switch", "-q", "-c", "develop");
		writeFileSync(join(work, "d.txt"), "dev");
		git(work, "add", "d.txt");
		git(work, "commit", "-q", "-m", "develop");
		git(work, "push", "-q", "origin", "develop");
		const develop = git(work, "rev-parse", "HEAD");
		const row = await prisma.repository.create({
			data: { sourceKind: "url", url: pathToFileURL(bare).href, fullName: "o/remote", defaultBranch: "develop" },
		});

		const base = await runBase(row.id);
		expect(base).toEqual({ workspace: "worktree", branch: "develop", head: develop });
		expect(base).not.toHaveProperty("worktrees");
	});

	it("lists a folder project's other worktrees, a detached one with branch null, and never the folder itself", async () => {
		const dir = folderRepo("with-trees", "main");
		const fix = join(env.root, "w", "with-trees-fix");
		const spike = join(env.root, "w", "with-trees-spike");
		git(dir, "worktree", "add", "-q", "-b", "fix/cart", fix);
		git(dir, "worktree", "add", "-q", "--detach", spike);
		const added = await repos.addSource({ source: dir });

		const base = await runBase(added.id);
		expect(base.worktrees).toEqual([
			{ path: await canonical(fix), branch: "fix/cart" },
			{ path: await canonical(spike), branch: null },
		]);
	});

	it("lists all 12 linked worktrees of a folder project, in git's order, and none as unread", async () => {
		const dir = folderRepo("many-trees", "main");
		const names = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
		const tree = (n: string) => join(env.root, "w", `many-trees-${n}`);
		for (const n of names) git(dir, "worktree", "add", "-q", "-b", `wt/${n}`, tree(n));
		const added = await repos.addSource({ source: dir });
		const worktrees: { path: string | null; branch: string }[] = [];
		for (const n of names) worktrees.push({ path: await canonical(tree(n)), branch: `wt/${n}` });

		expect(await runBase(added.id)).toEqual({
			workspace: "worktree",
			branch: "main",
			head: git(dir, "rev-parse", "HEAD"),
			base: { remote: null, branch: "main", fallback: "no_remote" },
			worktrees,
		});
	}, 180_000);

	it("lists the main checkout, and not itself, for a project added at a linked worktree", async () => {
		const dir = folderRepo("linked-main", "main");
		const fix = join(env.root, "w", "linked-main-fix");
		const spike = join(env.root, "w", "linked-main-spike");
		git(dir, "worktree", "add", "-q", "-b", "fix/cart", fix);
		git(dir, "worktree", "add", "-q", "--detach", spike);
		const added = await repos.addSource({ source: fix });

		const base = await runBase(added.id);
		expect(base.worktrees).toEqual([
			{ path: await canonical(dir), branch: "main" },
			{ path: await canonical(spike), branch: null },
		]);
	});

	it("flags the worktrees as unread, with an empty list, when git cannot list them, and still answers the branch", async () => {
		const dir = folderRepo("unlistable", "main");
		const added = await repos.addSource({ source: dir });
		rmSync(join(dir, ".git"), { recursive: true, force: true });

		expect(await runBase(added.id)).toMatchObject({
			workspace: "worktree",
			worktrees: [],
			worktreesUnread: true,
		});
	});

	it("flags the worktrees unread, never truncated, when git refuses -z and would split a path on its newline", async () => {
		const { setCheckoutGit } = await import("../../threads/dispatch/checkout-lease.js");
		const dir = folderRepo("old-git", "main");
		const added = await repos.addSource({ source: dir });
		setCheckoutGit(async (args) => {
			if (args.includes("-z")) throw new Error("error: unknown switch `z'");
			return {
				stdout: [
					"worktree /code/shop",
					"HEAD aaaa",
					"branch refs/heads/main",
					"",
					"worktree /code/shop\nfix",
					"HEAD bbbb",
					"branch refs/heads/fix",
					"",
				].join("\n"),
				stderr: "",
			};
		});
		try {
			expect(await runBase(added.id)).toMatchObject({
				workspace: "worktree",
				worktrees: [],
				worktreesUnread: true,
			});
		} finally {
			setCheckoutGit(null);
		}
	});

	it("leaves worktreesUnread off whenever git listed them, even an empty list or a URL project", async () => {
		const dir = folderRepo("listed", "main");
		const added = await repos.addSource({ source: dir });
		const base = await runBase(added.id);
		expect(base.worktrees).toEqual([]);
		expect(base).not.toHaveProperty("worktreesUnread");
	});

	it("carries the workIn the project remembers, and none while it remembers none", async () => {
		const dir = folderRepo("remembers", "main");
		const added = await repos.addSource({ source: dir });
		expect(await runBase(added.id)).not.toHaveProperty("workIn");

		await prisma.repository.update({ where: { id: added.id }, data: { workIn: "checkout" } });
		expect((await runBase(added.id)).workIn).toBe("checkout");

		await prisma.repository.update({ where: { id: added.id }, data: { workIn: "worktree" } });
		expect((await runBase(added.id)).workIn).toBe("worktree");
	});

	it("answers workspace folder and branch null for a plain folder that is not a git repository", async () => {
		const dir = join(env.root, "w", "plain");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "notes.txt"), "x");
		const added = await repos.addSource({ source: dir });
		expect(added.plain).toBe(true);

		expect(await runBase(added.id)).toMatchObject({ workspace: "folder", branch: null });
	});

	it("registers a working SSH source even when the API account sees a 404", async () => {
		const url = "git@github.com:owner/ssh-only.git";
		const gitSource = new RepoSourceService();
		const registration = new RepositoriesService(
			prisma,
			gitSource,
			gitCreds,
			telemetryStub(),
		);
		const head = "a".repeat(40);
		vi.spyOn(gitSource, "validate").mockImplementation(async (src) => {
			if (src.credential?.envInput(src.source).source !== "machine")
				throw Error("SSH key required");
			return { branch: "main", head };
		});
		const host = vi.fn(async (input: string) =>
			input.endsWith("/user")
				? Response.json({ login: "octocat" })
				: new Response(null, { status: 404 }),
		);
		vi.stubGlobal("fetch", host);
		vi.stubEnv("GH_TOKEN", "fixture-token");
		try {
			const { access } = await gitCreds.checkAccess(
				{ sourceKind: "url", url, pick: null, connectionId: null },
				true,
				"api",
			);
			expect(access).toMatchObject({ state: "denied", account: "octocat" });
			const row = await registration.addSource({ source: url });
			expect(row).toMatchObject({
				url,
				syncHead: head,
				syncBranch: "main",
				syncError: null,
			});
		} finally {
			vi.unstubAllGlobals();
			vi.unstubAllEnvs();
		}
	});

	it("reads an HTTPS project's existing mirror offline, without any credential lookup", async () => {
		const url = "https://git.invalid/o/offline.git";
		const work = folderRepo("offline-work", "main");
		const h1 = git(work, "rev-parse", "HEAD");
		git(work,"commit","--allow-empty","-qm","mirror advanced");
		const h2 = git(work, "rev-parse", "HEAD");
		const mirror = mirrorPathFor(url);
		mkdirSync(join(mirror, ".."), { recursive: true });
		git(env.root, "clone", "-q", "--mirror", work, mirror);
		const row = await prisma.repository.create({
			data: { sourceKind: "url", url, fullName: "o/offline", defaultBranch: "main",syncHead:h1 },
		});
		const lookups = [
			vi.spyOn(gitCreds, "withAccess"),
			vi.spyOn(gitCreds, "checkAccess"),
			vi.spyOn(gitCreds, "remoteCredential"),
			vi.spyOn(gitCreds, "resolveForUse"),
		];

		const base = await runBase(row.id);

		expect(base).toEqual({ workspace: "worktree", branch: "main", head: h2 });
		expect(lookups.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
		lookups.forEach((spy) => spy.mockRestore());
	});
});

describe("adding a project's folder again", () => {
	it("keeps the folder-gone mark while the folder is gone, and clears it once the folder is back", async () => {
		// A folder with no git keeps the name it was added by; git would name a repository its own way.
		const dir = join(env.root, "w", "comes-back");
		mkdirSync(dir, { recursive: true });
		const added = await repos.addSource({ source: dir });
		const at = new Date("2026-01-02T03:04:05Z");
		await prisma.repository.update({ where: { id: added.id }, data: { missingAt: at } });
		const away = `${dir}-away`;
		renameSync(dir, away);

		const again = await repos.addSource({ source: dir });
		const whileGone = await prisma.repository.findUnique({ where: { id: added.id } });
		renameSync(away, dir);
		await repos.addSource({ source: dir });
		const back = await prisma.repository.findUnique({ where: { id: added.id } });

		expect([again.id, whileGone?.missingAt, back?.missingAt]).toEqual([added.id, at, null]);
	});
});

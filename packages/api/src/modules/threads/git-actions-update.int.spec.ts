// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitCommand } from "@prismalens/contracts";
import { rmSync } from "@prismalens/config/held-files";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { GitActionsService } from "./git-actions.service.js";

vi.setConfig({ testTimeout: 18_000 }); // slowest test 5800 ms under load; 3x, rounded up to the second, at least 5 s (#1154)

const hoisted = vi.hoisted(() => ({
	originOf: vi.fn(),
	// The hosted network URLs the spawnGit mock rewrites to the local bare repository.
	network: {} as Record<string, string>,
}));
vi.mock("../integrations/git-access.js", async (orig) => ({
	...(await orig<typeof import("../integrations/git-access.js")>()),
	originOf: hoisted.originOf,
}));
// Only fetch, push and ls-remote reach the network; the real spawnGit runs them against the bare path.
vi.mock("../../core/harness/git-spawn.js", async (orig) => {
	const actual = await orig<typeof import("../../core/harness/git-spawn.js")>();
	return {
		...actual,
		spawnGit: (
			args: string[],
			opts: Parameters<typeof actual.spawnGit>[1],
		) =>
			actual.spawnGit(
				["fetch", "push", "ls-remote"].includes(args[0] ?? "")
					? args.map((a) => hoisted.network[a] ?? a)
					: args,
				opts,
			),
	};
});

const ID = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const GITHUB = "https://github.com/acme/shop.git";
const GITLAB = "https://gitlab.com/acme/shop.git";

describe("GitActionsService.execute: update, compare, restore, markReady", () => {
	let root: string;
	let dir: string;
	let bare: string;
	let other: string;
	let url = GITHUB;
	const run = (cwd: string, ...args: string[]) =>
		execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
	const git = (...args: string[]) => run(dir, ...args);
	const peer = (...args: string[]) => run(other, ...args);
	const put = (cwd: string, name: string, body: string) =>
		writeFileSync(join(cwd, name), body);

	const service = () => {
		const prisma = {
			investigation: {
				findUnique: vi.fn(async () => ({
					status: "idle",
					workspace: JSON.stringify({
						layout: "single",
						cwd: root,
						repos: [
							{
								name: "repo",
								dir,
								sourceKind: "url",
								url,
								subPath: null,
								connectionId: null,
								head: "x",
								branch: "feat",
								services: [],
							},
						],
					}),
				})),
			},
			job: { count: vi.fn(async () => 0) },
		};
		const credentials = {
			checkAccess: vi.fn(async () => ({
				access: {
					state: "ready",
					canPush: true,
					canOpenPr: true,
					account: "alice",
				},
				credential: {
					apiAuthorization: () => "Bearer test",
					envInput: () => ({ source: "machine" as const }),
					authorization: () => "Bearer test",
					env: () => ({}),
				},
			})),
		};
		const prs = {
			remotes: vi.fn(async () => [
				{
					repo: "acme/shop",
					host: url.includes("gitlab") ? "gitlab.com" : "github.com",
					ref: { url },
				},
			]),
			linkFromUser: vi.fn(async () => undefined),
		};
		const dispatch = {
			withAdmission: vi.fn(async (_id: string, work: () => Promise<unknown>) =>
				work(),
			),
		};
		return new GitActionsService(
			prisma as never,
			credentials as never,
			prs as never,
			dispatch as never,
		);
	};
	const exec = (command: GitCommand) => service().execute(ID, command);

	// One real fixture (bare remote, clone, peer clone) is built once and copied per test.
	let template: string;
	let gitConfig: string;
	const stubGitEnv = () => {
		const home = join(template, "..", "home");
		for (const [k, v] of Object.entries({
			HOME: home,
			USERPROFILE: home,
			GIT_CONFIG_GLOBAL: gitConfig,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
		}))
			vi.stubEnv(k, v);
		for (const k of Object.keys(process.env))
			if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)/.test(k))
				vi.stubEnv(k, undefined);
	};

	beforeAll(() => {
		const base = mkdtempSync(join(tmpdir(), "pl-git-update-tpl-"));
		template = join(base, "template");
		mkdirSync(template);
		mkdirSync(join(base, "home"));
		gitConfig = join(base, "home", ".gitconfig");
		writeFileSync(
			gitConfig,
			"[user]\n\tname = Test User\n\temail = test@example.com\n[core]\n\tautocrlf = false\n",
		);
		stubGitEnv();
		const tBare = join(template, "remote.git");
		const tDir = join(template, "repo");
		const tOther = join(template, "other");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", tBare]);
		execFileSync("git", ["clone", "-q", tBare, tDir]);
		put(tDir, "a.txt", "a0\n");
		put(tDir, "b.txt", "b0\n");
		run(tDir, "add", ".");
		run(tDir, "commit", "-q", "-m", "initial");
		run(tDir, "push", "-q", "origin", "main");
		run(tDir, "checkout", "-q", "-b", "feat");
		run(tDir, "push", "-q", "origin", "feat");
		run(tDir, "remote", "set-url", "origin", GITHUB);
		execFileSync("git", ["clone", "-q", tBare, tOther]);
		run(tOther, "config", "user.name", "Peer");
		run(tOther, "config", "user.email", "peer@example.com");
	});
	afterAll(() => {
		vi.unstubAllEnvs();
		rmSync(join(template, ".."), { recursive: true, force: true });
	});

	beforeEach(() => {
		url = GITHUB;
		stubGitEnv();
		root = mkdtempSync(join(tmpdir(), "pl-git-update-"));
		cpSync(template, root, { recursive: true });
		bare = join(root, "remote.git");
		dir = join(root, "repo");
		other = join(root, "other");
		run(other, "remote", "set-url", "origin", bare);
		hoisted.network[GITHUB] = bare;
		hoisted.network[GITLAB] = bare;
		hoisted.originOf.mockReset().mockImplementation(async () => url);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		rmSync(root, { recursive: true, force: true });
	});

	const commitAll = (cwd: string, name: string, body: string, msg: string) => {
		put(cwd, name, body);
		run(cwd, "add", ".");
		run(cwd, "commit", "-q", "-m", msg);
	};
	// main moves on the host while feat carries its own commit: a realistically diverged pair.
	const advanceMain = (name: string, body: string) => {
		peer("checkout", "-q", "main");
		commitAll(other, name, body, "main moves " + name);
		peer("push", "-q", "origin", "main");
	};
	const bareRef = (ref: string) =>
		execFileSync("git", ["--git-dir", bare, "rev-parse", ref], {
			encoding: "utf8",
		}).trim();

	it("merges the base into a diverged branch and leaves the tree clean", async () => {
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		advanceMain("c.txt", "c0\n");
		const feat = git("rev-parse", "HEAD");
		const result = await exec({ action: "update", head: "feat", base: "main" });
		expect(result.error).toBeUndefined();
		expect(result.conflicts).toBeUndefined();
		expect(git("show", "HEAD:c.txt")).toBe("c0");
		expect(git("show", "HEAD:b.txt")).toBe("b1");
		expect(git("status", "--porcelain")).toBe("");
		const parents = git("rev-list", "--parents", "-n1", "HEAD").split(" ");
		expect(parents).toHaveLength(3);
		expect(parents[1]).toBe(feat);
		expect(parents[2]).toBe(bareRef("refs/heads/main"));
	});

	it("returns the conflicting paths and mergeHead, and abort restores the exact original status", async () => {
		put(dir, "a.txt", "feat\n");
		git("commit", "-q", "-am", "feat edits a");
		const original = git("rev-parse", "HEAD");
		advanceMain("a.txt", "main\n");
		const before = git("status", "--porcelain=v2", "--branch");
		const result = await exec({ action: "update", head: "feat", base: "main" });
		expect(result.conflicts).toEqual(["a.txt"]);
		expect(result.mergeHead).toBe(run(dir, "rev-parse", "MERGE_HEAD"));
		expect(result.mergeAttempt).toEqual(expect.any(String));
		expect(await exec({ action: "conflicts", head: "feat" })).toMatchObject({
			conflicts: ["a.txt"],
		});
		const aborted = await exec({
			action: "abort",
			head: "feat",
			mergeHead: result.mergeHead as string,
			mergeAttempt: result.mergeAttempt as string,
		} as GitCommand);
		expect(aborted.error).toBeUndefined();
		expect(git("rev-parse", "HEAD")).toBe(original);
		expect(git("status", "--porcelain=v2", "--branch")).toBe(before);
		expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
	});

	const conflictOnA = () => {
		put(dir, "a.txt", "feat\n");
		git("commit", "-q", "-am", "feat edits a");
		advanceMain("a.txt", "main\n");
	};

	it("refuses an abort from a stale attempt after the identical merge was restarted", async () => {
		conflictOnA();
		const first = await exec({ action: "update", head: "feat", base: "main" });
		expect(first.mergeAttempt).toEqual(expect.any(String));
		git("merge", "--abort");
		const second = await exec({ action: "update", head: "feat", base: "main" });
		expect(second.mergeHead).toBe(first.mergeHead);
		expect(second.mergeAttempt).toEqual(expect.any(String));
		expect(second.mergeAttempt).not.toBe(first.mergeAttempt);
		const stale = await exec({
			action: "abort",
			head: "feat",
			mergeHead: first.mergeHead as string,
			mergeAttempt: first.mergeAttempt as string,
		} as GitCommand);
		expect(stale.error).toBe(true);
		expect(stale.message).toBe(
			"The merge changed. Review the current conflicts.",
		);
		expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toBe(
			second.mergeHead,
		);
	});

	it("aborts after every conflict was resolved and staged", async () => {
		conflictOnA();
		const original = git("rev-parse", "HEAD");
		const before = git("status", "--porcelain=v2", "--branch");
		const result = await exec({ action: "update", head: "feat", base: "main" });
		put(dir, "a.txt", "resolved\n");
		git("add", "a.txt");
		expect(git("diff", "--name-only", "--diff-filter=U")).toBe("");
		const aborted = await exec({
			action: "abort",
			head: "feat",
			mergeHead: result.mergeHead as string,
			mergeAttempt: result.mergeAttempt as string,
		} as GitCommand);
		expect(aborted.error).toBeUndefined();
		expect(aborted.message).toBe("Merge aborted.");
		expect(git("rev-parse", "HEAD")).toBe(original);
		expect(git("status", "--porcelain=v2", "--branch")).toBe(before);
		expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
	});

	it("lists conflicts of a detached HEAD merge when the command omits head", async () => {
		conflictOnA();
		git("fetch", "-q", bare, "main");
		git("checkout", "-q", "--detach");
		expect(() => git("merge", "--no-edit", "FETCH_HEAD")).toThrow();
		const result = await exec({ action: "conflicts" } as GitCommand);
		expect(result.error).toBeUndefined();
		expect(result.conflicts).toEqual(["a.txt"]);
		expect(result.mergeHead).toBe(git("rev-parse", "MERGE_HEAD"));
	});

	it("restore pushes a local branch to the differently named upstream branch", async () => {
		git("checkout", "-q", "-b", "local-fix");
		git("push", "-q", bare, "local-fix:remote-fix");
		git(
			"fetch",
			"-q",
			bare,
			"+refs/heads/remote-fix:refs/remotes/origin/remote-fix",
		);
		git("branch", "--set-upstream-to=origin/remote-fix");
		commitAll(dir, "b.txt", "b1\n", "local fix");
		const tip = git("rev-parse", "HEAD");
		peer("push", "-q", "origin", "--delete", "remote-fix");
		const result = await exec({
			action: "restore",
			head: "local-fix",
			upstream: "origin/remote-fix",
		} as GitCommand);
		expect(result.error).toBeUndefined();
		expect(bareRef("refs/heads/remote-fix")).toBe(tip);
		expect(() => bareRef("refs/heads/local-fix")).toThrow();
		expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe(
			"origin/remote-fix",
		);
		expect(git("rev-parse", "@{upstream}")).toBe(tip);
	});

	it("refuses to update a dirty tree and changes nothing", async () => {
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		advanceMain("c.txt", "c0\n");
		put(dir, "a.txt", "dirty\n");
		const before = git("status", "--porcelain=v2", "--branch");
		const head = git("rev-parse", "HEAD");
		const result = await exec({ action: "update", head: "feat", base: "main" });
		expect(result.error).toBe(true);
		expect(result.message).toBe("Commit or stash your changes before updating.");
		expect(git("rev-parse", "HEAD")).toBe(head);
		expect(git("status", "--porcelain=v2", "--branch")).toBe(before);
	});

	it("compare shows both sides: the commits each has and the files that differ between the tips", async () => {
		commitAll(dir, "b.txt", "b1\n", "local only");
		const local = git("rev-parse", "HEAD");
		peer("checkout", "-q", "feat");
		commitAll(other, "d.txt", "d0\n", "remote only");
		peer("push", "-q", "origin", "feat");
		const remote = peer("rev-parse", "HEAD");
		const result = await exec({ action: "compare", head: "feat" });
		expect(result.error).toBeUndefined();
		expect(result.comparison?.local).toBe(local);
		expect(result.comparison?.remote).toBe(remote);
		// git log --left-right local...remote: "<" marks local-only, ">" remote-only.
		expect(result.comparison?.commits).toMatch(/^<.* local only$/m);
		expect(result.comparison?.commits).toMatch(/^>.* remote only$/m);
		expect([...(result.comparison?.files ?? [])].sort()).toEqual([
			"b.txt",
			"d.txt",
		]);
		expect(git("diff", "--name-only", local, remote).split("\n").sort()).toEqual(
			["b.txt", "d.txt"],
		);
	});

	it("restore recreates a branch the remote lost from the current local branch", async () => {
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		const tip = git("rev-parse", "HEAD");
		peer("push", "-q", "origin", "--delete", "feat");
		expect(() => bareRef("refs/heads/feat")).toThrow();
		const result = await exec({ action: "restore", head: "feat" });
		expect(result.error).toBeUndefined();
		expect(bareRef("refs/heads/feat")).toBe(tip);
		expect(git("rev-parse", "HEAD")).toBe(tip);
	});

	it("restore reports a local tracking failure after creating the remote branch, and a retry finishes tracking", async () => {
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		const tip = git("rev-parse", "HEAD");
		const staleTracking = git("rev-parse", "refs/remotes/origin/feat");
		expect(staleTracking).not.toBe(tip);
		peer("push", "-q", "origin", "--delete", "feat");
		const lock = join(dir, ".git", "refs", "remotes", "origin", "feat.lock");
		writeFileSync(lock, "");
		const failed = await exec({ action: "restore", head: "feat" });
		expect(failed.error).toBe(true);
		expect(failed.message).toBe(
			"alice: The remote branch exists, but local tracking failed. Retry Restore to finish tracking it.",
		);
		expect(bareRef("refs/heads/feat")).toBe(tip);
		expect(git("rev-parse", "refs/remotes/origin/feat")).toBe(staleTracking);
		rmSync(lock, { force: true });
		const retried = await exec({ action: "restore", head: "feat" });
		expect(retried.error).toBeUndefined();
		expect(bareRef("refs/heads/feat")).toBe(tip);
		expect(git("rev-parse", "refs/remotes/origin/feat")).toBe(tip);
		expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feat");
		expect(git("rev-parse", "@{upstream}")).toBe(tip);
	});

	it("restore in a single-branch clone leaves @{upstream} resolving to the pushed tip and main still tracked", async () => {
		const mainRefspec = "+refs/heads/main:refs/remotes/origin/main";
		run(dir, "config", "--unset-all", "remote.origin.fetch");
		run(dir, "config", "--add", "remote.origin.fetch", mainRefspec);
		run(dir, "update-ref", "-d", "refs/remotes/origin/feat");
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		const tip = git("rev-parse", "HEAD");
		peer("push", "-q", "origin", "--delete", "feat");
		const result = await exec({ action: "restore", head: "feat" });
		expect(result.error).toBeUndefined();
		expect(bareRef("refs/heads/feat")).toBe(tip);
		expect(git("rev-parse", "@{upstream}")).toBe(tip);
		expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feat");
		expect(git("config", "--get-all", "remote.origin.fetch").split("\n")).toContain(
			mainRefspec,
		);
		expect(git("rev-parse", "refs/remotes/origin/main")).toBe(
			bareRef("refs/heads/main"),
		);
	});

	it("restore refuses while the remote branch still exists and leaves it untouched", async () => {
		commitAll(dir, "b.txt", "b1\n", "feat edits b");
		const remoteTip = bareRef("refs/heads/feat");
		const result = await exec({ action: "restore", head: "feat" });
		expect(result.error).toBe(true);
		expect(result.message).toBe(
			"alice: The branch already exists. Compare it before pushing.",
		);
		expect(bareRef("refs/heads/feat")).toBe(remoteTip);
	});

	const stubFetch = (
		reply: (u: string, method: string) => unknown,
	): { url: string; method: string; body: string; auth: string }[] => {
		const calls: { url: string; method: string; body: string; auth: string }[] =
			[];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (u: string, init?: RequestInit) => {
				const method = init?.method ?? "GET";
				calls.push({
					url: String(u),
					method,
					body: String(init?.body ?? ""),
					auth: String(
						(init?.headers as Record<string, string> | undefined)
							?.Authorization,
					),
				});
				return new Response(JSON.stringify(reply(String(u), method)), {
					status: 200,
				});
			}),
		);
		return calls;
	};

	it("markReady on GitHub reads the pull request then sends the markPullRequestReadyForReview mutation with its node id", async () => {
		const calls = stubFetch((u) =>
			u.endsWith("/graphql")
				? {
						data: {
							markPullRequestReadyForReview: { pullRequest: { isDraft: false } },
						},
					}
				: { node_id: "PR_1", state: "open", draft: true, head: { ref: "feat", repo: {full_name:"acme/shop"} } },
		);
		const result = await exec({ action: "markReady", head: "feat", number: 7 });
		expect(result.error).toBeUndefined();
		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({ method: "GET", auth: "Bearer test" });
		expect(calls[0]?.url).toMatch(/\/repos\/acme\/shop\/pulls\/7$/);
		expect(calls[1]).toMatchObject({ method: "POST", auth: "Bearer test" });
		expect(calls[1]?.url).toMatch(/\/graphql$/);
		const sent = JSON.parse(calls[1]?.body ?? "{}");
		expect(sent.query).toContain("markPullRequestReadyForReview");
		expect(sent.variables).toEqual({ id: "PR_1" });
	});

	it("markReady on GitHub refuses a pull request from another branch and sends no mutation", async () => {
		const calls = stubFetch(() => ({
			node_id: "PR_1",
			state: "open",
			draft: true,
			head: { ref: "other" },
		}));
		const result = await exec({ action: "markReady", head: "feat", number: 7 });
		expect(result.error).toBe(true);
		expect(result.message).toBe(
			"alice: Check that the request is open and belongs to this branch.",
		);
		expect(calls.map((c) => c.method)).toEqual(["GET"]);
	});

	it("markReady on GitHub refuses a pull request whose head is a fork and sends no mutation", async () => {
		const calls = stubFetch(() => ({
			node_id: "PR_1",
			state: "open",
			draft: true,
			head: { ref: "feat", repo: { full_name: "mallory/shop" } },
		}));
		const result = await exec({ action: "markReady", head: "feat", number: 7 });
		expect(result.error).toBe(true);
		expect(result.message).toBe(
			"alice: Check that the request is open and belongs to this branch.",
		);
		expect(calls.map((c) => c.method)).toEqual(["GET"]);
	});

	it("markReady on GitLab refuses a merge request from a fork project and sends no update", async () => {
		url = GITLAB;
		const calls = stubFetch(() => ({
			state: "opened",
			source_branch: "feat",
			title: "Draft: Fix",
			draft: true,
			source_project_id: 9,
			target_project_id: 5,
		}));
		const result = await exec({ action: "markReady", head: "feat", number: 7 });
		expect(result.error).toBe(true);
		expect(result.message).toBe(
			"alice: Check that the request is open and belongs to this branch.",
		);
		expect(calls.map((c) => c.method)).toEqual(["GET"]);
	});

	it("markReady on GitLab PUTs only the title without its Draft prefix", async () => {
		url = GITLAB;
		const calls = stubFetch((_u, method) =>
			method === "PUT"
				? { draft: false }
				: {
						state: "opened",
						source_branch: "feat",
						title: "Draft: Fix",
						draft: true,
						source_project_id: 5,
						target_project_id: 5,
					},
		);
		const result = await exec({ action: "markReady", head: "feat", number: 7 });
		expect(result.error).toBeUndefined();
		expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
		expect(calls[1]?.url).toMatch(
			/\/projects\/acme%2Fshop\/merge_requests\/7$/,
		);
		expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({ title: "Fix" });
	});
});

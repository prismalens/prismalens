// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Real git: what an agent's own git or pull request command acts on, read before a person answers. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentAskFacts } from "./agent-ask-facts.js";

vi.setConfig({ testTimeout: 15_000 });

let root: string;
let dir: string;
const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: dir, encoding: "utf8" }).trim();
const save = (path: string, text: string) => writeFileSync(join(dir, path), text);
const facts = (command: string | null, prs: PullRequest[] = []) =>
	agentAskFacts({ command, cwd: dir }, async () => prs);

const REPO = {
	host: "github",
	repository: "acme/shop",
	repositoryUrl: "https://github.com/acme/shop",
} as const;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-ask-facts-"));
	dir = join(root, "work");
	mkdirSync(dir);
	git("init", "-q", "-b", "main");
	git("config", "core.autocrlf", "false");
	git("remote", "add", "origin", "https://github.com/acme/shop.git");
	save("cart.ts", "one\n");
	git("add", "-A");
	git("commit", "-q", "-m", "start");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	git("switch", "-q", "-c", "fix/cart");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("agentAskFacts", () => {
	it("reads a commit's branch, message and staged files", async () => {
		save("cart.ts", "one\ntwo\n");
		git("add", "cart.ts");
		expect(await facts('git commit -m "Round the total"')).toEqual({
			branch: "fix/cart",
			action: {
				kind: "commit",
				head: "fix/cart",
				message: "Round the total",
				changes: {
					total: 1,
					additions: 1,
					deletions: 0,
					files: [{ path: "cart.ts", additions: 1, deletions: 0 }],
				},
			},
		});
	});

	it.each([
		["git add -A && git commit -m Round", ["cart.ts", "new.ts"]],
		["git add new.ts && git commit -m Round", ["new.ts"]],
		["git commit -am Round", ["cart.ts"]],
	])("names what `%s` will stage, and stages nothing itself", async (line, paths) => {
		save("cart.ts", "one\ntwo\n");
		save("new.ts", "a\nb\n");
		const { action } = await facts(line);
		expect(action).toMatchObject({ kind: "commit", message: "Round" });
		expect(action?.changes?.files.map((f) => f.path)).toEqual(paths);
		expect(action?.changes?.total).toBe(paths.length);
		expect(git("diff", "--cached", "--name-only")).toBe("");
	});

	it("reads a commit past the name and address given for it, and none past a setting that could run something", async () => {
		save("cart.ts", "one\ntwo\n");
		git("add", "cart.ts");
		expect((await facts('git -c user.name=T -c user.email=t@t.local commit -m "Round"')).action).toMatchObject({
			kind: "commit",
			message: "Round",
			changes: { total: 1, additions: 1, deletions: 0 },
		});
		expect(await facts('git -c core.hooksPath=evil commit -m "Round"')).toEqual({ branch: "fix/cart" });
	});

	it("reads a push to its own branch, and names the target when it is another", async () => {
		save("cart.ts", "one\ntwo\n");
		git("commit", "-q", "-am", "two");
		expect((await facts("git push -u origin fix/cart")).action).toEqual({
			kind: "push",
			...REPO,
			head: "fix/cart",
		});
		expect((await facts("git push origin HEAD:main")).action).toEqual({
			kind: "push",
			...REPO,
			head: "fix/cart",
			base: "main",
			commits: 1,
			changes: {
				total: 1,
				additions: 1,
				deletions: 0,
				files: [{ path: "cart.ts", additions: 1, deletions: 0 }],
			},
		});
	});

	it("reads a push to a remote with no web address by that remote's own name", async () => {
		git("remote", "set-url", "origin", join(root, "shop.git"));
		expect((await facts("git push -u origin fix/cart")).action).toEqual({
			kind: "push",
			host: "other",
			repository: "shop",
			head: "fix/cart",
		});
	});

	it("reads a push from no branch by its target, and nothing when it names none", async () => {
		git("switch", "-q", "--detach");
		expect((await facts("git push -u origin HEAD:fix/readme")).action).toEqual({
			kind: "push",
			...REPO,
			base: "fix/readme",
		});
		expect(await facts("git push")).toEqual({});
	});

	it("reads the pull request a merge names from those the thread holds", async () => {
		const pr = {
			number: 27,
			url: "https://github.com/acme/shop/pull/27",
			repo: "acme/shop",
			host: "github",
			title: "Fix cart rounding",
			state: "open",
			headRef: "fix/cart",
			baseRef: "main",
			headSha: "a".repeat(40),
		} as unknown as PullRequest;
		const merge = { kind: "merge", number: 27, title: "Fix cart rounding", method: "squash", base: "main", head: "fix/cart" };
		expect((await facts("gh pr merge 27 --squash", [pr])).action).toMatchObject(merge);
		expect((await facts("gh pr merge --squash", [pr])).action).toMatchObject(merge);
		expect((await facts("gh pr merge fix/cart --squash", [pr])).action).toMatchObject(merge);
	});

	const pr = {
		number: 27,
		url: "https://github.com/acme/shop/pull/27",
		repo: "acme/shop",
		host: "github",
		title: "Fix cart rounding",
		state: "open",
		headRef: "fix/cart",
		baseRef: "main",
		headSha: "a".repeat(40),
	} as unknown as PullRequest;
	const named = { number: 27, url: pr.url, host: "github", title: "Fix cart rounding" };

	it.each([
		["python ../tools/merge.py", { branch: "fix/cart", pr: named }],
		["gh pr merge 27 --admin", { branch: "fix/cart", pr: named }],
		["git push | tee log", { branch: "fix/cart", pr: named }],
		["pnpm test", { branch: "fix/cart" }],
	])("gives `%s` the pull request of its branch only when it may reach it", async (line, given) => {
		expect(await facts(line, [pr])).toEqual(given);
	});

	const OF_27 = { ...REPO, number: 27, url: pr.url };
	const KNOWN_27 = { ...OF_27, title: "Fix cart rounding", head: "fix/cart", base: "main" };
	const squash = { kind: "merge", method: "squash" };
	const drop = { deletesBranch: true };
	it.each([
		["gh pr merge 27 --squash --delete-branch", OF_27, { ...squash, ...drop }],
		["gh pr merge 27 --repo acme/shop --squash --delete-branch", OF_27, { ...squash, ...drop }],
		["gh pr merge 27 -R acme/shop -s", OF_27, squash],
		["gh pr merge -R github.com/Acme/Shop 27 -s", OF_27, squash],
		["gh pr merge --repo=https://github.com/acme/shop.git 27 -s", OF_27, squash],
		["gh pr -R acme/shop merge 27 --squash", OF_27, squash],
		["gh pr merge --squash --delete-branch 27", OF_27, { ...squash, ...drop }],
		["gh pr merge -sd 27", OF_27, { ...squash, ...drop }],
		["gh pr merge '#27' --squash", OF_27, squash],
		["gh pr merge https://github.com/acme/shop/pull/27 --squash", OF_27, squash],
		["gh pr merge --squash", { ...REPO, head: "fix/cart" }, squash],
		["gh pr merge fix/cart --squash", { ...REPO, head: "fix/cart" }, squash],
		["gh pr merge 27 --merge", OF_27, { kind: "merge", method: "merge" }],
		["gh pr merge 27 --rebase", OF_27, { kind: "merge", method: "rebase" }],
		["gh pr merge 27 --auto --squash", OF_27, { kind: "auto_merge_on", method: "squash" }],
		["gh pr merge 27 --auto", OF_27, { kind: "auto_merge_on" }],
		["gh pr merge 27 --disable-auto", OF_27, { kind: "auto_merge_off" }],
		["gh pr merge 27 --squash --match-head-commit abc1234 -t Done -b Text", OF_27, squash],
		["gh pr merge 27 --squash 2>&1 | tail -n 20", OF_27, squash],
		["GH_PAGER=cat gh.exe pr merge 27 --squash && echo merged", OF_27, squash],
		["gh pr ready 27", OF_27, { kind: "mark_ready" }],
	])("reads `%s` from its own words, and whole once the host has answered", async (line, unread, act) => {
		expect(await facts(line)).toEqual({ branch: "fix/cart", action: { ...unread, ...act } });
		expect(await facts(line, [pr])).toEqual({ branch: "fix/cart", action: { ...KNOWN_27, ...act } });
	});

	it("reads a merge in another repository by that repository, never as this one's", async () => {
		const other = {
			host: "github",
			repository: "acme/till",
			repositoryUrl: "https://github.com/acme/till",
			number: 27,
			url: "https://github.com/acme/till/pull/27",
		};
		expect((await facts("gh pr merge 27 --repo acme/till --squash", [pr])).action).toEqual({ ...other, ...squash });
		expect((await facts("gh pr merge https://github.com/acme/till/pull/27 --squash", [pr])).action).toEqual({
			...other,
			...squash,
		});
	});

	it.each([
		["git commit -mRound", { message: "Round" }],
		["git commit -qam Round", { message: "Round" }],
		["git commit --message=Round -m More", { message: "Round" }],
		["git commit -m 'Round\n\nand $more; text'", { message: "Round" }],
		["git commit -m @'\nRound\n'@", { message: "Round" }],
		["git commit --no-verify -S --author \"A <a@b.c>\" -m Round 2>&1", { message: "Round" }],
		["git status && git add cart.ts && git commit -m Round && git log -1", { message: "Round" }],
		["git commit -F message.txt", {}],
	])("reads the commit `%s` makes", async (line, said) => {
		save("cart.ts", "one\ntwo\n");
		git("add", "cart.ts");
		expect((await facts(line)).action).toEqual({
			kind: "commit",
			head: "fix/cart",
			...said,
			changes: { total: 1, additions: 1, deletions: 0, files: [{ path: "cart.ts", additions: 1, deletions: 0 }] },
		});
	});

	it("leaves out the files of a commit that names its own, which are not the staged ones", async () => {
		save("new.ts", "a\n");
		git("add", "new.ts");
		expect((await facts("git commit -m Round -- cart.ts")).action).toEqual({
			kind: "commit",
			head: "fix/cart",
			message: "Round",
		});
	});

	it.each([
		["git push", {}],
		["git push origin", {}],
		["git push --quiet origin HEAD", {}],
		["git push --force origin fix/cart", { force: true }],
		["git push -fu origin fix/cart", { force: true }],
		["git push --force-with-lease", { force: true }],
		["git push origin +fix/cart", { force: true }],
	])("reads the push `%s` makes", async (line, more) => {
		expect((await facts(line)).action).toEqual({ kind: "push", ...REPO, head: "fix/cart", ...more });
	});

	it("reads a command in the folder it moves to", async () => {
		git("worktree", "add", "-q", "-b", "fix/till", join(root, "till"));
		const till = { cwd: join(root, "till"), branch: "fix/till", action: { kind: "push", ...REPO, head: "fix/till" } };
		expect(await facts("cd ../till && git push")).toEqual(till);
		expect(await facts("git -C ../till push")).toEqual(till);
		expect(await facts("git push && cd ../till")).toEqual({ branch: "fix/cart", action: { ...till.action, head: "fix/cart" } });
	});

	it("reads a new pull request's target and title from the repository when the command leaves them out", async () => {
		git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
		save("cart.ts", "one\ntwo\n");
		git("commit", "-q", "-am", "Round the total");
		expect((await facts("gh pr create --fill --label bug")).action).toMatchObject({
			kind: "open_pr",
			title: "Round the total",
			head: "fix/cart",
			base: "main",
			commits: 1,
		});
		expect((await facts("gh pr create --title Mine --repo other/shop")).action).toBeUndefined();
	});

	it("reads a new pull request's title and target", async () => {
		expect((await facts('gh pr create --title "Fix cart" --base main --body "x"')).action).toMatchObject({
			kind: "open_pr",
			...REPO,
			title: "Fix cart",
			head: "fix/cart",
			base: "main",
		});
	});

	it.each([
		["a push with more after it", "git push && rm -rf dist"],
		["a piped command", "git push | tee log"],
		["a push to another remote", "git push backup fix/cart"],
		["a push of another branch", "git push origin main"],
		["another command", "pnpm test"],
		["no command", null],
	])("gives %s its branch alone", async (_what, command) => {
		expect(await facts(command)).toEqual({ branch: "fix/cart" });
	});

	it("says nothing of a folder with no git", async () => {
		expect(await agentAskFacts({ command: "git push", cwd: root }, async () => [])).toEqual({});
	});
});

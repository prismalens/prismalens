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

	it("names no files for a commit whose own line stages them", async () => {
		save("cart.ts", "one\ntwo\n");
		expect(await facts('git add -A && git commit -m "Round"')).toEqual({
			branch: "fix/cart",
			action: { kind: "commit", head: "fix/cart", message: "Round" },
		});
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
		expect(await facts("gh pr merge 28 --squash", [pr])).toEqual({ branch: "fix/cart" });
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
		["a forced push", "git push --force origin fix/cart"],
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

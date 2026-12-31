// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Where a thread's new worktree starts, and that it stays there when the remote moves on and PrismaLens restarts. */
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorktreeBase } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function commit(repo: string, file: string): string {
	writeFileSync(join(repo, file), file);
	git(repo, "add", file);
	git(repo, "commit", "-q", "-m", file);
	return git(repo, "rev-parse", "HEAD");
}

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const ended = (id: string) =>
	eventually(
		() => pl.api<{ status: string; liveTurn?: unknown }>(threadPath(id)),
		(t) => !["pending", "running", "queued"].includes(t.status) && !t.liveTurn,
		`the turn of ${id} to end`,
		60_000,
	);

/** The thread's one repository: where it is, and what its worktree started from. */
async function repoOf(id: string) {
	const { workspace } = await pl.api<{ workspace: { repos: { dir: string; head: string; from?: string; base?: WorktreeBase }[] } }>(threadPath(id));
	const [repo] = workspace.repos;
	if (!repo) throw new Error("the thread has no repository");
	return { dir: repo.dir, head: repo.head, from: repo.from, base: repo.base };
}

it.each([
	["its remote's default branch as it is now", "reached", true, undefined],
	["the default branch last fetched, saying why, when the remote is gone", "gone", false, "remote_unreachable"],
] as const)("starts from %s, leaves the person's folder alone, and stays there across a restart", async (_what, name, online, fallback) => {
	const remote = pl.localRepo(`remote-${name}`);
	const cloned = git(remote, "rev-parse", "HEAD");
	const folder = join(pl.workspace, `folder-${name}`);
	git(pl.workspace, "clone", "-q", remote, folder);
	git(folder, "switch", "-q", "-c", "feature");
	const feature = commit(folder, "mine.txt");
	writeFileSync(join(folder, "README.md"), "not committed\n");
	const now = commit(remote, "newer.txt");
	if (!online) rmSync(remote, { recursive: true, force: true });
	const project = (await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: folder } })).id;
	releaseRun(`HOLD-${name}`, pl.fakeState);

	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "project", repositoryId: project },
			text: `fake-session:in-place HOLD-${name}: add a note`,
			accessLevel: "auto",
			workIn: "worktree",
		},
	});
	await ended(id);

	const started = await repoOf(id);
	expect(started).toEqual({
		dir: expect.any(String),
		head: online ? now : cloned,
		from: "main",
		base: { remote: "origin", branch: "main", ...(fallback ? { fallback } : {}) },
	});
	expect([existsSync(join(started.dir, "newer.txt")), existsSync(join(started.dir, "mine.txt"))]).toEqual([online, false]);
	const theirs = () => [git(folder, "rev-parse", "HEAD"), git(folder, "symbolic-ref", "--short", "HEAD"), git(folder, "status", "--porcelain")];
	expect(theirs()).toEqual([feature, "feature", "M README.md"]);

	const at = git(started.dir, "rev-parse", "HEAD");
	if (online) commit(remote, "newest.txt");
	await pl.stop();
	await pl.boot();
	const sent = await pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: "and another" });
	expect(sent.status).toBe(202);
	await eventually(async () => existsSync(join(started.dir, "pl-follow-up.txt")), Boolean, "the follow-up's file", 60_000);
	await ended(id);

	expect(await repoOf(id)).toEqual(started);
	expect(git(started.dir, "rev-parse", "HEAD")).toBe(at);
	expect(existsSync(join(started.dir, "newest.txt"))).toBe(false);
	expect(theirs()).toEqual([feature, "feature", "M README.md"]);
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a thread's changes are measured from, over HTTP: a thread started at one commit and rebased
 * onto a newer remote main, while the project's own main stays behind.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangesBases, WorktreeChanges } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const origin = join(pl.workspace, "origin");
const source = join(pl.workspace, "shop");
let threadId = "";
let worktree = "";
let repo = "";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
		cwd,
		encoding: "utf8",
	}).trim();
const commit = (cwd: string, file: string) => {
	writeFileSync(join(cwd, file), `${file}\n`);
	git(cwd, "add", file);
	git(cwd, "commit", "-q", "-m", file);
	return git(cwd, "rev-parse", "HEAD");
};
const idle = (what: string) =>
	eventually(
		() => pl.api<{ status: string }>(threadPath(threadId)),
		(t) => !["pending", "running", "queued"].includes(t.status),
		what,
		30_000,
	);
const only = (c: WorktreeChanges) => {
	const [r] = c.repos;
	if (r?.state !== "ok") throw new Error(`not ok: ${JSON.stringify(r)}`);
	return r;
};
const changes = async (query = "") =>
	only(await pl.api<WorktreeChanges>(`${threadPath(threadId)}/changes${query}`));
const paths = async (query = "") => (await changes(query)).files.map((f) => f.path).sort();
const against = async () => (await changes("?scope=all")).scoped?.against;
const pick = (branch: string | null) =>
	pl.api(`${threadPath(threadId)}/changes/base`, { method: "PUT", body: { repo, branch } });

beforeAll(async () => {
	await pl.boot();
	mkdirSync(origin, { recursive: true });
	git(origin, "init", "-q", "-b", "main");
	git(origin, "config", "core.autocrlf", "false");
	commit(origin, "README.md");
	git(pl.workspace, "clone", "-q", "-c", "core.autocrlf=false", origin, source);
	const project = await pl.api<{ id: string }>("/repositories/source", {
		method: "POST",
		body: { source },
	});
	const started = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "project", repositoryId: project.id }, text: "fake-session:echo hello" },
	});
	threadId = started.threadId;
	await idle("the first turn to end");
	const thread = await pl.api<{ workspace: { cwd: string; repos: { name: string }[] } }>(
		threadPath(threadId),
	);
	worktree = thread.workspace.cwd;
	repo = thread.workspace.repos[0]?.name ?? "";
	commit(origin, "upstream-1.txt");
	commit(origin, "upstream-2.txt");
	git(worktree, "pull", "-q", "--rebase", "origin", "main");
	commit(worktree, "mine-1.txt");
	commit(worktree, "mine-2.txt");
}, 120_000);

afterAll(() => pl.dispose());

describe("The branch a thread's changes are measured from", () => {
	it("lists exactly the two files committed after a rebase onto the newer remote main, and names main", async () => {
		expect(await paths()).toEqual(["mine-1.txt", "mine-2.txt"]);
		expect(await paths("?scope=all")).toEqual(["mine-1.txt", "mine-2.txt"]);
		expect(await against()).toEqual({ name: "main", picked: false, contained: false });
	});

	it("measures from the branch a person picks, keeps it through a follow-up, and goes back to the automatic one", async () => {
		git(worktree, "branch", "halfway", "HEAD~1");
		const offered = await pl.api<ChangesBases>(
			`${threadPath(threadId)}/changes/bases?repo=${encodeURIComponent(repo)}&query=half`,
		);
		expect(offered).toEqual({
			automatic: "main",
			branches: [{ name: "halfway", remote: false }],
			more: false,
		});

		expect(await pick("halfway")).toEqual({ branch: "halfway" });
		expect(await paths("?scope=all")).toEqual(["mine-2.txt"]);
		await pl.api(`${threadPath(threadId)}/messages`, { method: "POST", body: { text: "again" } });
		await eventually(
			() =>
				pl.api<{ events: { kind: string; text?: string }[] }>(
					`${threadPath(threadId)}/events?limit=200`,
				),
			({ events }) => events.some((e) => e.kind === "operator_message" && e.text === "again"),
			"the follow-up to be delivered",
			30_000,
		);
		await idle("the follow-up to end");
		expect(await against()).toEqual({ name: "halfway", picked: true, contained: false });

		expect(await pick(null)).toEqual({ branch: null });
		expect(await against()).toEqual({ name: "main", picked: false, contained: false });
	});

	it("refuses a branch that is not here", async () => {
		await expect(pick("missing")).rejects.toThrow(/There is no branch missing here/);
	});
});

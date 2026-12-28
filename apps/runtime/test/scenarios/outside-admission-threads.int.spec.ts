// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's turns against a settled thread, a deleted worktree and a sign-in its vendor keeps to people. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	RunWorkspace,
	RunWorkspaceSettings,
	ThreadBatchCount,
	ThreadBatchResult,
} from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadBatchService } from "../../src/threads/thread-batch.service.js";
import { ThreadLifecycleService } from "../../src/threads/thread-lifecycle.service.js";
import {
	asNew,
	type Caller,
	caller,
	everything,
	resolved,
	sendAs,
	startAs,
	threadOf,
} from "../../src/transport/tool-clients/__fixtures__/admission.js";
import { prisma } from "../../src/transport/tool-clients/__fixtures__/outside-apps.js";
import {
	closeOwnerApp,
	pl,
} from "../../src/transport/tool-clients/__fixtures__/owner.js";
import {
	bootWithAgent,
	completed,
	dispatching,
	ended,
	personsThread,
	promptsWith,
	row,
	say,
} from "./support/outside-turns.js";

vi.setConfig({ testTimeout: 60_000 });

let app: Caller;

beforeAll(async () => {
	await bootWithAgent();
	app = await caller();
}, 90_000);
afterAll(closeOwnerApp);
beforeEach(() => asNew(app));

type Workspaces = { settings: RunWorkspaceSettings };

/** Runs `pass` with "Always remove" chosen, which removes each clean worktree the pass ends. */
async function removing(pass: () => Promise<void>): Promise<void> {
	const path = "/settings/run-workspace";
	const { settings } = await pl.api<Workspaces>(path);
	const put = (body: RunWorkspaceSettings) =>
		pl.api(path, { method: "PUT", body });
	await put({ ...settings, retention: { kind: "always-remove" } });
	try {
		await pass();
	} finally {
		await put(settings);
	}
}

/** One teardown pass after every Undo window. */
const teardown = () =>
	removing(() =>
		resolved<ThreadLifecycleService>(ThreadLifecycleService).teardownDue(
			new Date(Date.now() + 86_400_000),
		),
	);

/** A project whose commits are all on a remote, so a settled thread's clean worktree may be removed. */
async function pushedProject(name: string): Promise<string> {
	const repo = pl.localRepo(name);
	const remote = join(pl.workspace, `remote-${name}.git`);
	execFileSync("git", ["init", "-q", "--bare", remote]);
	execFileSync("git", ["remote", "add", "origin", remote], { cwd: repo });
	execFileSync("git", ["push", "-q", "origin", "main"], { cwd: repo });
	const { id } = await pl.api<{ id: string }>("/repositories/source", {
		method: "POST",
		body: { source: repo },
	});
	return id;
}

async function threadInWorktree(projectId: string) {
	const { threadId: id } = await pl.api<{ threadId: string }>(
		"/threads",
		{
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId: projectId },
				text: "Look at the readme",
				workIn: "worktree",
				accessLevel: "auto",
			},
		},
	);
	await completed(id);
	const workspace = JSON.parse((await row(id)).workspace ?? "null") as RunWorkspace;
	const dir = workspace.repos[0]?.dir;
	if (!dir) throw new Error(`no worktree: ${JSON.stringify(workspace)}`);
	return { id, dir };
}

describe("a thread in a worktree", () => {
	it("that is settled refuses a message as settled, and with reopen runs it and keeps the worktree the settling would remove", async () => {
		const projectId = await pushedProject("settling");
		const kept = await threadInWorktree(projectId);
		const control = await threadInWorktree(projectId);
		for (const { id } of [kept, control])
			await pl.api(`${threadPath(id)}/settle`, {
				method: "POST",
				body: { settled: true },
			});
		const before = await everything();
		expect(await sendAs(app, kept.id)).toEqual({ code: "settled" });
		expect(await everything()).toEqual(before);

		await dispatching(false);
		try {
			expect(
				await sendAs(app, kept.id, { text: "Once more", reopen: true }),
			).toEqual({ state: "started", threadId: kept.id, replayed: false });
			expect((await row(kept.id)).teardownAt).toBeNull();
			expect((await row(control.id)).teardownAt).toEqual(expect.any(Date));
			await teardown();
			expect([existsSync(kept.dir), existsSync(control.dir)]).toEqual([
				true,
				false,
			]);
		} finally {
			await dispatching(true);
		}
		await completed(kept.id);
		await teardown();
		expect(existsSync(kept.dir)).toBe(true);
		expect(promptsWith("Once more")).toHaveLength(1);
	});

	it("that is deleted without being settled loses its clean worktree after Undo's window, and one with unsaved work keeps it", async () => {
		const projectId = await pushedProject("purged");
		const clean = await threadInWorktree(projectId);
		const changed = await threadInWorktree(projectId);
		const unsaved = join(changed.dir, "unsaved.txt");
		writeFileSync(unsaved, "mine");
		const { batchId } = await pl.api<ThreadBatchCount>("/threads/batch/count", {
			method: "POST",
			body: { action: "delete", ids: [clean.id, changed.id] },
		});
		const { undoUntil } = await pl.api<ThreadBatchResult>(
			`/threads/batch/${batchId}/apply`,
			{ method: "POST", body: {} },
		);
		const deadline = Date.parse(undoUntil ?? "");
		const purge = (at: number) =>
			removing(() =>
				resolved<ThreadBatchService>(ThreadBatchService).purge(new Date(at)),
			);
		const left = async () => ({
			threads: await prisma.thread.count({
				where: { id: { in: [clean.id, changed.id] } },
			}),
			clean: existsSync(clean.dir),
			unsaved: existsSync(unsaved),
			checkout: existsSync(join(pl.workspace, "repo-purged", ".git")),
		});

		await purge(deadline - 1);
		expect(await left()).toEqual({
			threads: 2,
			clean: true,
			unsaved: true,
			checkout: true,
		});
		await purge(deadline + 1);
		expect(await left()).toEqual({
			threads: 0,
			clean: false,
			unsaved: true,
			checkout: true,
		});
	});

	it("that was deleted refuses a message in the words the person gets, leaving nothing", async () => {
		const { id, dir } = await threadInWorktree(await pushedProject("deleted"));
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		const said = await say(id, "Go on");
		const { message } = (await said.json()) as { message: string };
		expect(said.status).toBe(409);
		expect(message).toContain("is gone");
		const before = await everything();
		expect(await sendAs(app, id)).toEqual({ code: "refused", message });
		expect(await everything()).toEqual(before);
	});
});

/** The vendor's own clause, as the refusal quotes it. */
const BARRED = "any non-interactive batch call scenarios is prohibited";

describe("a sign-in its vendor keeps to people", () => {
	it("refuses an app's start before the agent gets it", async () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-sp-not-a-key");
		try {
			const id = threadOf(await startAs(app, { text: "Start by the app" }));
			const refused = await ended(id);
			expect(refused.status).toBe("failed");
			expect(refused.error).toMatch(/^Connected apps can't use Claude Code on /);
			expect(refused.error).toContain(BARRED);
			expect(promptsWith("Start by the app")).toEqual([]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("refuses an app's message before the agent gets it, and still runs the person's in the same thread", async () => {
		const id = await personsThread("Look at the plan key");
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-sp-not-a-key");
		try {
			threadOf(await sendAs(app, id, { text: "By the app" }));
			await ended(id);
			expect(promptsWith("By the app")).toEqual([]);
			const events = await prisma.threadEvent.findMany({
				where: { threadId: id },
			});
			const refusals = events.filter((e) => e.event.includes(BARRED));
			expect(refusals).toHaveLength(1);
			expect(JSON.parse(refusals[0]?.event ?? "{}").message).toMatch(
				/^Connected apps can't use Claude Code on /,
			);
			expect((await say(id, "By the person")).status).toBe(202);
			await completed(id);
			expect(promptsWith("By the person")).toEqual(["By the person"]);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

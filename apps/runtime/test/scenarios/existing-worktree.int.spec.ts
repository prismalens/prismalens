// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A thread started in a worktree the person made with git: it works there, and only while it is still that worktree. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import {
	countJobs,
	readThreadRow,
} from "./support/helpers-projects.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();
let repo = "";
let project = "";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" }).toString();

beforeAll(async () => {
	await pl.boot();
	repo = pl.localRepo("trees");
	project = (await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: repo } })).id;
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const ended = async (id: string) => {
	await eventually(
		() => pl.api<{ status: string; liveTurn?: unknown }>(threadPath(id)),
		(t) => !["pending", "running", "queued"].includes(t.status) && !t.liveTurn,
		`the turn of ${id} to end`,
		60_000,
	);
	// A message sent while the run's job still closes waits in the line, and is not checked yet.
	await eventually(
		async () => countJobs(pl, { threadId: id, status: "running" }),
		(open) => open === 0,
		`the job of ${id} to close`,
		60_000,
	);
};

/** A worktree on a branch of its own, and a finished thread started in it. */
async function started(name: string) {
	const tree = join(pl.workspace, `tree-${name}`);
	git(repo, "worktree", "add", "-q", "-b", name, tree);
	const hold = `HOLD-${name}`;
	releaseRun(hold, pl.fakeState);
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "project", repositoryId: project },
			text: `fake-session:in-place ${hold}: add a note`,
			accessLevel: "auto",
			worktree: tree,
		},
	});
	await ended(id);
	return { id, tree, real: realpathSync.native(tree) };
}

const send = async (id: string) => {
	const res = await pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: "and another" });
	return { status: res.status, body: (await res.json()) as { message?: string } };
};

const goneAt = (path: string) => ({
	status: 409,
	body: expect.objectContaining({
		message: `Your checkout ${path} is gone or is now somewhere else. Start a new thread in a new worktree.`,
	}),
});

describe("a thread started in an existing worktree", () => {
	let thread: Awaited<ReturnType<typeof started>>;
	beforeAll(async () => {
		thread = await started("own");
	}, 90_000);

	it("works in place there, its first prompt run in that folder", async () => {
		const row = await readThreadRow(pl, thread.id);
		const ws = JSON.parse(row.workspace ?? "{}") as { layout: string; cwd: string; borrowed?: { path: string; branch: string } };

		expect([row.status, ws.layout, ws.cwd, ws.borrowed?.path, ws.borrowed?.branch]).toEqual([
			"completed",
			"in_place",
			thread.real,
			thread.real,
			"own",
		]);
		expect(existsSync(join(thread.tree, "pl-in-place.txt"))).toBe(true);
		expect(existsSync(join(repo, "pl-in-place.txt"))).toBe(false);
	});

	it("runs a second message there too", async () => {
		expect((await send(thread.id)).status).toBe(202);
		await eventually(async () => existsSync(join(thread.tree, "pl-follow-up.txt")), Boolean, "the follow-up's file", 60_000);
		await ended(thread.id);

		expect((await pl.thread(thread.id)).status).toBe("completed");
		expect(existsSync(join(repo, "pl-follow-up.txt"))).toBe(false);
	});

	it("runs its next message there after PrismaLens restarts", async () => {
		rmSync(join(thread.tree, "pl-follow-up.txt"));
		await pl.stop();
		await pl.boot();

		expect((await send(thread.id)).status).toBe(202);
		await eventually(async () => existsSync(join(thread.tree, "pl-follow-up.txt")), Boolean, "the follow-up's file", 60_000);
		await ended(thread.id);

		expect((await pl.thread(thread.id)).status).toBe("completed");
		expect(existsSync(join(repo, "pl-follow-up.txt"))).toBe(false);
	});
});

describe("the next message of a thread whose worktree is not there any more", () => {
	it("is refused once git has removed the worktree", async () => {
		const { id, tree, real } = await started("removed");
		git(repo, "worktree", "remove", "--force", tree);

		expect(await send(id)).toEqual(goneAt(real));
		expect(existsSync(tree)).toBe(false);
	});

	it.each([
		["git removed the worktree there", "swapped", true],
		["its folder was only deleted, and git still lists the path", "replaced", false],
	])("is refused when another repository's checkout stands at that path after %s", async (_, name, removed) => {
		const { id, tree, real } = await started(name);
		if (removed) git(repo, "worktree", "remove", "--force", tree);
		else rmSync(tree, { recursive: true, force: true });
		mkdirSync(tree);
		git(tree, "init", "-q", "-b", "main");
		writeFileSync(join(tree, "README.md"), "another\n");
		git(tree, "add", ".");
		git(tree, "commit", "-q", "-m", "another");

		expect(await send(id)).toEqual(goneAt(real));
		expect(existsSync(join(tree, "pl-follow-up.txt"))).toBe(false);
		rmSync(tree, { recursive: true, force: true });
	});
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Threads on a plain project of two repositories, through the API with real git and the fake agent. */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_RUN_WORKSPACE_SETTINGS, type ThreadRoots } from "@prismalens/wire";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppClock } from "../../test/scenarios/support/app-clock.js";
import { fakeGitHost } from "../../test/scenarios/support/git-host.js";
import { eventually, ScenarioApp } from "../../test/scenarios/support/scenario-app.js";
import { onThreadTerminal } from "../agents/harness/thread-scripts.js";

vi.setConfig({ testTimeout: 60_000 }); // real runs; 3x the slowest (#1154)

/** While set, a worktree PrismaLens removed is off the disk but its removal is not reported yet. */
const removal = vi.hoisted(() => ({ held: null as Promise<void> | null }));
vi.mock("@prismalens/agent-host", async (original) => {
	const real = await original<typeof import("@prismalens/agent-host")>();
	return {
		...real,
		releaseWorkspace: async (input: Parameters<typeof real.releaseWorkspace>[0]) => {
			const records = await real.releaseWorkspace(input);
			if (records[0]?.removed && records[0].reason !== "gone") await removal.held;
			return records;
		},
	};
});

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
}, 60_000);

const loop = async () => {
	const { DispatchService } = await import("./dispatch/dispatch.service.js");
	return pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"];
};

beforeEach(async () => {
	vi.restoreAllMocks();
});
afterEach(async () => {
	const prisma = await pl.prisma();
	await (await loop()).stop();
	await prisma.job.deleteMany();
	await prisma.checkoutLease.deleteMany();
	(await loop()).start();
});

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).toString().trim();

/** A folder with no git that holds the repositories `a` and `b`, added as one project. */
async function plainProject(name: string) {
	const top = join(pl.workspace, name);
	mkdirSync(top);
	for (const repo of ["a", "b"]) {
		const dir = join(top, repo);
		mkdirSync(dir);
		writeFileSync(join(dir, "README.md"), `# ${repo}\n`);
		git(dir, "init", "-q", "-b", "main");
		git(dir, "add", ".");
		git(dir, "commit", "-q", "-m", "init");
	}
	const { id } = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: top } });
	await pl.api(`/repositories/${id}/scan`, { method: "POST" });
	const prisma = await pl.prisma();
	const { members } = await prisma.repository.findUniqueOrThrow({
		where: { id },
		include: { members: { orderBy: { position: "asc" } } },
	});
	expect(members.map((m) => m.destination)).toEqual(["a", "b"]);
	const [a, b] = members as [(typeof members)[number], (typeof members)[number]];
	return { id, a, b };
}

const send = async (repositoryId: string, over: Record<string, unknown> = {}) => {
	const res = await pl.fetchAs("POST", "/threads", {
		subject: { kind: "project", repositoryId },
		text: "Read the readme",
		accessLevel: "auto",
		...over,
	});
	return { status: res.status, body: (await res.json()) as Record<string, string> };
};
const start = async (repositoryId: string, over: Record<string, unknown> = {}) => {
	const sent = await send(repositoryId, over);
	expect(sent.status).toBe(200);
	return sent.body.threadId as string;
};
const row = async (id: string) => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
const ended = (id: string) =>
	eventually(
		() => row(id),
		(r) => !["pending", "running"].includes(r.status),
		`thread ${id} to end`,
		40_000,
	);
const dirs = async (id: string) =>
	(JSON.parse((await row(id)).workspace ?? "null") as { repos: { dir: string }[] }).repos.map((r) => r.dir);
const agentEvents = async (id: string) =>
	(await (await pl.prisma()).threadEvent.findMany({ where: { threadId: id } }))
		.map((e) => (JSON.parse(e.event) as { kind: string }).kind)
		.filter((k) => k.startsWith("agent"));
/** The follow-ups the fake agent answered, by the message each answer quotes. */
const answers = async (id: string) =>
	(await (await pl.prisma()).threadEvent.findMany({ where: { threadId: id } })).filter(({ event }) =>
		event.includes("On your question (*And the other one?*)"),
	).length;
const jobData = async (id: string) =>
	JSON.parse((await (await pl.prisma()).job.findFirstOrThrow({ where: { threadId: id } })).payload) as {
		chat: { text: string };
		resume?: { context?: { addendum?: string } };
		thread: { repos: { root: { memberId: string; name: string } }[]; skipped?: unknown[] };
	};

describe("a grouped project's threads", () => {
	it("A busy second checkout leaves no lease, run, job or claimed draft.", async () => {
		const p = await plainProject("busy");
		await (await loop()).stop();
		// Pending, so live: it holds b's checkout.
		await start(p.id, { workIn: "checkout", roots: [{ memberId: p.b.id }] });
		const prisma = await pl.prisma();
		const counts = async () => ({
			threads: await prisma.thread.count(),
			jobs: await prisma.job.count(),
			leases: await prisma.checkoutLease.count(),
			roots: await prisma.threadRoot.count(),
		});
		const before = await counts();
		expect(before.leases).toBe(1);
		const draftKey = randomUUID();
		const file = await pl.upload(`/threads/drafts/${draftKey}/attachments`, "x", "cart");
		const refused = await send(p.id, {
			workIn: "checkout",
			roots: [{ memberId: p.a.id }, { memberId: p.b.id }],
			attachments: [file.id],
			attachmentsAt: [0],
			draftKey,
		});
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("CONFLICT");
		expect(refused.body.message).toContain(p.b.path);
		expect(await counts()).toEqual(before);
		expect(await prisma.attachment.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({
			threadId: null,
			draftKey,
		});
	});

	it("A thread in the checkout of one repository of a plain project takes a follow-up there.", async () => {
		const p = await plainProject("one-checkout");
		const id = await start(p.id, { workIn: "checkout", roots: [{ memberId: p.b.id }] });
		expect((await ended(id)).status).toBe("completed");
		const before = (await agentEvents(id)).length;
		const sent = await followUp(id);
		expect({ status: sent.status, body: await sent.text() }).toMatchObject({ status: 202 });
		const done = await ended(id);
		expect({ status: done.status, error: done.error }).toEqual({ status: "completed", error: null });
		expect((await agentEvents(id)).length).toBeGreaterThan(before);
		expect(await dirs(id)).toEqual([p.b.path]);
	});

	it("Picking the checkout for one thread leaves the project's own choice as it was.", async () => {
		const p = await plainProject("picked-once");
		await (await loop()).stop();
		const settings = () => pl.api(`/repositories/${p.id}/settings`);
		const before = await settings();
		const roots = [{ memberId: p.b.id }];
		const id = await start(p.id, { workIn: "checkout", roots });
		const leases = (await pl.prisma()).checkoutLease;
		expect(await leases.count({ where: { threadId: id } })).toBe(1);
		expect(await settings()).toEqual(before);
		const next = await start(p.id, { roots });
		expect(await leases.count({ where: { threadId: next } })).toBe(0);
	});

	it("A fork of a thread that works in clones starts at the commit only its clone holds.", async () => {
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, method: "clone" },
		});
		try {
			const t = await workedThread("clone-fork");
			git(t.b, "commit", "-q", "--allow-empty", "-m", "only in the clone");
			const head = git(t.b, "rev-parse", "HEAD");
			const refs = git(t.p.b.path, "for-each-ref");
			const res = await pl.fetchAs("POST", `/threads/${t.id}/fork`, { mode: "fork", text: "Carry on" });
			expect(res.status).toBe(200);
			const fork = ((await res.json()) as { threadId: string }).threadId;
			const done = await ended(fork);
			expect({ status: done.status, error: done.error }).toEqual({ status: "completed", error: null });
			const [, b] = (await dirs(fork)) as [string, string];
			expect(git(b, "rev-parse", "HEAD")).toBe(head);
			expect(git(t.p.b.path, "for-each-ref")).toBe(refs);
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it("A repository without the chosen branch fails the start in words, not a git command line.", async () => {
		const p = await plainProject("no-branch");
		const id = await start(p.id, { roots: [{ memberId: p.a.id }, { memberId: p.b.id, baseRef: "gone-branch" }] });
		const done = await ended(id);
		expect({ status: done.status, endReason: done.endReason, error: done.error }).toEqual({
			status: "failed",
			endReason: "repo_failed",
			error: "Couldn't open b: it has no branch or commit gone-branch",
		});
	});

	it("A failed second worktree never prompts the agent.", async () => {
		const p = await plainProject("fails");
		const heads = [git(p.a.path, "rev-parse", "HEAD"), git(p.b.path, "rev-parse", "HEAD")];
		const { RepoSourceService } = await import("../agents/harness/repo-source.service.js");
		const real = RepoSourceService.prototype.snapshot;
		let first = "";
		let firstWasMade = false;
		vi.spyOn(RepoSourceService.prototype, "snapshot").mockImplementation(async function (
			this: InstanceType<typeof RepoSourceService>,
			...args: Parameters<typeof real>
		) {
			if (args[0].source === p.a.path) {
				const out = await real.apply(this, args);
				first = args[1];
				return out;
			}
			// Only once the first worktree is on disk, so its removal is what is observed.
			await vi.waitFor(() => expect(first).not.toBe(""), { timeout: 20_000 });
			firstWasMade = existsSync(join(first, "README.md"));
			throw new Error("the disk refused");
		});

		const id = await start(p.id);
		const done = await ended(id);
		expect({ status: done.status, endReason: done.endReason, error: done.error }).toEqual({
			status: "failed",
			endReason: "repo_failed",
			error: "Couldn't open b: the disk refused",
		});
		expect(await agentEvents(id)).toEqual([]);
		expect(done.acpSessionId).toBeNull();
		expect(firstWasMade).toBe(true);
		expect(existsSync(first)).toBe(false);
		for (const [i, m] of [p.a, p.b].entries()) {
			expect(git(m.path, "rev-parse", "HEAD")).toBe(heads[i]);
			expect(git(m.path, "status", "--porcelain")).toBe("");
			expect(git(m.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
			expect(git(m.path, "branch", "--format=%(refname:short)")).toBe("main");
		}
	});

	it("Two independent threads and an authorized child can work in separate worktrees of a plain project.", async () => {
		const p = await plainProject("apart");
		const value = JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10 });
		await (await pl.prisma()).setting.upsert({
			where: { key: "threads.tree" },
			create: { key: "threads.tree", value },
			update: { value },
		});
		await (await loop()).stop();
		const one = await start(p.id);
		const two = await start(p.id);
		await startChild(one);
		const child = (await (await pl.prisma()).thread.findFirstOrThrow({ where: { parentId: one } })).id;
		(await loop()).start();

		const all: string[] = [];
		for (const id of [one, two, child]) {
			expect((await ended(id)).status).toBe("completed");
			expect(await agentEvents(id)).not.toEqual([]);
			const own = await dirs(id);
			expect(own).toHaveLength(2);
			for (const dir of own) expect(existsSync(join(dir, "README.md"))).toBe(true);
			all.push(...own);
		}
		expect(new Set(all).size).toBe(6);
		for (const m of [p.a, p.b])
			expect(git(m.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(4);
	});
});

/** A thread whose second repository cannot be opened: it waits to start again. */
async function failedStart(name: string) {
	const p = await plainProject(name);
	const id = await start(p.id, { roots: [{ memberId: p.a.id }, { memberId: p.b.id, baseRef: "no-such-ref" }] });
	expect((await ended(id)).endReason).toBe("repo_failed");
	// The thread shows as failed before its job ends; a loop stopped in between leaves the job running for good.
	await eventually(
		() => jobStatus(id),
		(s) => s === "failed",
		`the job of ${id} to end`,
	);
	return { p, id };
}
const jobStatus = async (id: string) =>
	(await (await pl.prisma()).job.findUniqueOrThrow({ where: { threadId: id } })).status;
/** A failed start in the moment before its job ends. */
async function finishingStart(name: string) {
	const { id } = await failedStart(name);
	await (await loop()).stop();
	const jobs = (await pl.prisma()).job;
	await jobs.update({ where: { threadId: id }, data: { status: "running" } });
	return { id, finish: () => jobs.update({ where: { threadId: id }, data: { status: "failed" } }) };
}
const startAgain = async (id: string, without?: string[]) => {
	const res = await pl.fetchAs("POST", `/threads/${id}/start-again`, without ? { without } : {});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("starting a thread again", () => {
	it("startAgain twice at once admits exactly one.", async () => {
		const { id } = await failedStart("twice");
		await (await loop()).stop();
		const both = await Promise.all([startAgain(id), startAgain(id)]);
		expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(both.find((r) => r.status === 409)?.body.message).toBe("This thread is not waiting to start again.");
		const jobs = await (await pl.prisma()).job.findMany({ where: { threadId: id } });
		expect(jobs.map((j) => j.status)).toEqual(["pending"]);
	});

	it("startAgain waits while the failed start's job is finishing; of two presses, one starts and the other is told.", async () => {
		const { id, finish } = await finishingStart("finishing");
		const answered: number[] = [];
		const both = [startAgain(id), startAgain(id)].map(async (press) => {
			const answer = await press;
			answered.push(answer.status);
			return answer;
		});
		await new Promise((done) => setTimeout(done, 500));
		expect(answered).toEqual([]);
		expect((await row(id)).status).toBe("failed");
		await finish();
		const said = await Promise.all(both);
		expect(said.map((r) => r.status).sort()).toEqual([200, 409]);
		expect(said.find((r) => r.status === 409)?.body.message).toBe("This thread is not waiting to start again.");
		expect((await row(id)).status).toBe("pending");
		expect(await jobStatus(id)).toBe("pending");
	});

	it("startAgain is refused with why when the job does not finish in time, changes nothing, and works once it has.", async () => {
		const { id, finish } = await finishingStart("stuck");
		const time = installAppClock();
		const refused: Awaited<ReturnType<typeof startAgain>>[] = [];
		try {
			void startAgain(id).then((answer) => refused.push(answer));
			await eventually(
				async () => {
					for (let i = 0; i < 20; i++) await time.tick(100);
					return refused.length;
				},
				(n) => n === 1,
				"the wait to run out",
				40_000,
			);
		} finally {
			time.restore();
		}
		expect(refused[0]?.status).toBe(409);
		expect(refused[0]?.body.message).toBe("The previous run is still finishing. Try again.");
		const left = await row(id);
		expect([left.status, left.endReason]).toEqual(["failed", "repo_failed"]);
		expect(await jobStatus(id)).toBe("running");
		await finish();
		expect((await startAgain(id)).status).toBe(200);
		expect(await jobStatus(id)).toBe("pending");
	});

	it("startAgain without a repository that did not stop the last start is refused, and nothing starts.", async () => {
		const { p, id } = await failedStart("stale");
		await (await loop()).stop();
		const jobs = async () => (await pl.prisma()).job.findMany({ where: { threadId: id } });
		const before = await jobs();
		expect(before).toHaveLength(1);
		const refused = await startAgain(id, [p.a.id]);
		expect(refused.status).toBe(409);
		expect(refused.body.message).toBe("a is not what stopped the last start. Look at this thread again.");
		expect((await row(id)).endReason).toBe("repo_failed");
		expect(await jobs()).toEqual(before);
	});

	it("startAgain without a repository marks it skipped, leaves it out of the job, lists it, and keeps the first message.", async () => {
		const { p, id } = await failedStart("without");
		await (await loop()).stop();
		expect((await startAgain(id, [p.b.id])).status).toBe(200);
		const left = { repo: "b", reason: "you started without it" };
		const job = await jobData(id);
		expect(job.thread.repos.map((r) => r.root.memberId)).toEqual([p.a.id]);
		expect(job.thread.skipped).toEqual([left]);
		expect(job.chat.text).toBe("Read the readme");
		const roots = await (await pl.prisma()).threadRoot.findMany({ where: { threadId: id }, orderBy: { position: "asc" } });
		expect(roots.map((r) => [r.name, r.skipped && JSON.parse(r.skipped), r.failure])).toEqual([
			["a", null, null],
			["b", left, null],
		]);
		(await loop()).start();
		expect((await ended(id)).status).toBe("completed");
		expect(await dirs(id)).toHaveLength(1);
	});
});

/** A completed thread on a project with these settings of its own. */
async function workedThread(name: string, set: { location?: string } = {}) {
	const p = await plainProject(name);
	if (set.location) mkdirSync(set.location);
	const { revision } = await pl.api<{ revision: number }>(`/repositories/${p.id}/settings`);
	await pl.api(`/repositories/${p.id}/settings`, { method: "PATCH", body: { revision, set } });
	const id = await start(p.id);
	expect((await ended(id)).status).toBe("completed");
	// Until then the turn still has the folders, and Windows refuses to delete one. A held removal keeps its job open.
	if (!removal.held) await jobEnded(id);
	const [a, b] = (await dirs(id)) as [string, string];
	return { p, id, a, b };
}
/** Waits for the thread's job, which ends after the thread does: a message sent in between only queues behind it. */
const jobEnded = async (id: string) =>
	eventually(
		async () => (await pl.prisma()).job.findFirstOrThrow({ where: { threadId: id } }),
		(job) => job.status !== "running",
		`the job of thread ${id} to end`,
		20_000,
	);
/** Stops the loop once the thread's job has ended: cut before that, it never ends. */
async function stopLoopAfter(id: string) {
	await jobEnded(id);
	await (await loop()).stop();
}
const followUp = (id: string) => pl.fetchAs("POST", `/threads/${id}/messages`, { text: "And the other one?" });
const continueInNew = async (id: string) => {
	const res = await pl.fetchAs("POST", `/threads/${id}/new-worktree`, {});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

/** Once the turn has let go of the folder, which is after the thread ends. */
const removeTree = (id: string, dir: string) =>
	eventually(
		() => pl.api<{ removed: boolean }>(`/threads/${id}/workspaces/remove`, { method: "POST", body: { dir } }),
		(r) => r.removed,
		`${dir} to be removed`,
		20_000,
	);

describe("the settings a thread keeps for each repository", () => {
	it("a saved teardown that can't be read runs nothing, and the other repository's still runs", async () => {
		const marker = (name: string) => join(pl.workspace, `torn-${name}`);
		const touch = (name: string) => {
			const command = `node -e "require('fs').writeFileSync(process.argv[1],'')" "${marker(name)}"`;
			return { posix: command, windows: command };
		};
		const t = await workedThread("frozen-teardown");
		const prisma = await pl.prisma();
		for (const [root, teardown] of [[t.p.a, 7], [t.p.b, touch("own")]] as const) {
			const where = { threadId: t.id, memberId: root.id };
			const { settings } = await prisma.threadRoot.findFirstOrThrow({ where });
			await prisma.threadRoot.updateMany({ where, data: { settings: JSON.stringify({ ...JSON.parse(settings), teardown }) } });
		}
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, teardown: touch("app") },
		});
		try {
			await removeTree(t.id, t.a);
			await removeTree(t.id, t.b);
			expect([t.a, t.b, marker("app"), marker("own")].map((path) => existsSync(path))).toEqual([false, false, false, true]);
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it("a command that can't be read at the start is told for each repository that takes it", async () => {
		const p = await plainProject("frozen-unread");
		const prisma = await pl.prisma();
		const ofB = { where: { id: p.b.id }, data: { overrides: JSON.stringify({ setup: {}, teardown: 4 }) } };
		await prisma.repository.update({
			where: { id: p.id },
			data: { overrides: JSON.stringify({ setup: 3 }), members: { update: ofB } },
		});
		const id = await start(p.id);
		expect((await ended(id)).status).toBe("completed");
		const told = (await prisma.threadEvent.findMany({ where: { threadId: id }, orderBy: { seq: "asc" } }))
			.map((e) => JSON.parse(e.event) as { kind: string; name: string; where: string; status: string })
			.filter((e) => e.kind === "script_run");
		expect(told.map((e) => [e.name, e.where, e.status])).toEqual([
			["Setup", "a", "unreadable"],
			["Cleanup", "b", "unreadable"],
		]);
	});
});

/** Moves the thread's folders to a location nobody set up here, as on a drive that is not plugged in. */
async function unplug(id: string, drive: string) {
	const away = (dir: string) => dir.replace(drive, join(pl.workspace, "unplugged-drive"));
	const saved = await row(id);
	const moved = (json: string | null) =>
		JSON.stringify(JSON.parse(json as string), (_k, v) => (typeof v === "string" ? away(v) : v));
	await (await pl.prisma()).thread.update({
		where: { id },
		data: { workspace: moved(saved.workspace), keptWorktrees: moved(saved.keptWorktrees) },
	});
	return away;
}

describe("a thread's worktree deleted outside PrismaLens", () => {
	it.each(["runs", "is cancelled"])(
		"a Continue whose drive is unplugged before it %s leaves the thread waiting for its folders.",
		async (how) => {
			const drive = join(pl.workspace, `drive-${how.replace(" ", "-")}`);
			const t = await workedThread(`unplugged-${how.replace(" ", "-")}`, { location: drive });
			rmSync(t.a, { recursive: true, force: true });
			await followUp(t.id);
			await stopLoopAfter(t.id);
			expect((await continueInNew(t.id)).status).toBe(200);
			const away = await unplug(t.id, drive);
			if (how === "runs") (await loop()).start();
			else expect((await pl.fetchAs("POST", `/threads/${t.id}/cancel`, {})).status).toBe(200);
			const done = await ended(t.id);
			// The mark lands just after the turn's own end.
			const now = await eventually(() => row(t.id), (r) => r.status === "failed", `thread ${done.id} to be blocked`, 5_000);
			expect({ endReason: now.endReason, error: now.error }).toEqual({
				endReason: "folder_gone",
				error: `PrismaLens can't reach ${away(t.a)}, ${away(t.b)} now. Reconnect the drive, then send again.`,
			});
		},
	);

	it("continueInNew brings the branch's commit back at the same path, tells the agent what is lost, and clears endReason.", async () => {
		// Worktrees stand on a branch of their own, so there is one to bring back.
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: DEFAULT_RUN_WORKSPACE_SETTINGS,
		});
		const t = await workedThread("deleted");
		writeFileSync(join(t.b, "kept.txt"), "committed");
		git(t.b, "add", "kept.txt");
		git(t.b, "commit", "-q", "-m", "work");
		const head = git(t.b, "rev-parse", "HEAD");
		const branch = git(t.b, "rev-parse", "--abbrev-ref", "HEAD");
		expect(branch).toMatch(/^pl\//);
		writeFileSync(join(t.b, "lost.txt"), "uncommitted");
		rmSync(t.b, { recursive: true, force: true });

		await followUp(t.id);
		expect((await row(t.id)).endReason).toBe("folder_gone");
		await stopLoopAfter(t.id);
		expect((await continueInNew(t.id)).status).toBe(200);
		const addendum = (await jobData(t.id)).resume?.context?.addendum;
		expect(addendum).toContain(`b: branch ${branch} at ${head.slice(0, 12)}`);
		expect(addendum).toContain("Uncommitted changes in the deleted folder are lost.");
		(await loop()).start();

		const done = await ended(t.id);
		expect({ status: done.status, endReason: done.endReason }).toEqual({ status: "completed", endReason: null });
		expect(git(t.b, "rev-parse", "HEAD")).toBe(head);
		expect(git(t.b, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch);
		expect(existsSync(join(t.b, "kept.txt"))).toBe(true);
		expect(existsSync(join(t.b, "lost.txt"))).toBe(false);
	});

	it("a message sent while PrismaLens is still removing the finished turn's worktrees is answered.", async () => {
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "remove-unless-changed" } },
		});
		let reported = () => {};
		removal.held = new Promise((done) => {
			reported = done;
		});
		try {
			const t = await workedThread("reply-at-once");
			await eventually(async () => existsSync(t.a), (there) => !there, "the first worktree to be removed", 20_000);
			expect(await answers(t.id)).toBe(0);
			const sending = followUp(t.id);
			// A refusal comes back at once; a send that waits for the removal needs it to end.
			await Promise.race([sending, new Promise((r) => setTimeout(r, 2_000))]);
			reported();
			const sent = await sending;
			expect({ status: sent.status, body: await sent.text() }).toMatchObject({ status: 202 });
			const done = await ended(t.id);
			expect({ status: done.status, endReason: done.endReason, error: done.error }).toEqual({
				status: "completed",
				endReason: null,
				error: null,
			});
			expect(await answers(t.id)).toBe(1);
		} finally {
			reported();
			removal.held = null;
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it.each(["has ended", "is still going"])(
		"a message once the removal %s makes the worktrees again at their last commits, each kept branch too, and setup runs again.",
		async (when) => {
			const marker = join(pl.workspace, `set-up-${when.length}`);
			const command = `node -e "require('fs').appendFileSync(process.argv[1],'x')" "${marker}"`;
			await pl.api("/settings/run-workspace", {
				method: "PUT",
				body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, setup: { posix: command, windows: command } },
			});
			let reported = () => {};
			try {
				const t = await workedThread(`again-${when.length}`);
				expect(readFileSync(marker, "utf8")).toBe("xx");
				git(t.a, "commit", "-q", "--allow-empty", "-m", "later");
				const at = (dir: string) => [git(dir, "rev-parse", "HEAD"), git(dir, "branch", "--show-current")];
				const [a, b] = [at(t.a), at(t.b)];
				expect(a[0]).not.toBe(git(t.p.a.path, "rev-parse", "main"));
				if (when === "is still going")
					removal.held = new Promise((done) => {
						reported = done;
					});
				await (await pl.prisma()).thread.update({ where: { id: t.id }, data: { title: "Another name by now" } });
				const removed = Promise.all([t.a, t.b].map((dir) => removeTree(t.id, dir)));
				await eventually(
					async () => [t.a, t.b].filter((dir) => existsSync(dir)),
					(left) => !left.length,
					"both worktrees to be removed",
					20_000,
				);
				if (when === "has ended") await removed;
				const sending = followUp(t.id);
				if (when === "is still going") await Promise.race([sending, new Promise((r) => setTimeout(r, 2_000))]);
				reported();
				await removed;
				expect((await sending).status).toBe(202);
				const done = await ended(t.id);
				expect({ status: done.status, endReason: done.endReason, error: done.error }).toEqual({
					status: "completed",
					endReason: null,
					error: null,
				});
				expect(at(t.a)).toEqual(a);
				// Nothing was committed on the other one's branch, so that went too: its new one has the name of now.
				expect(at(t.b)).toEqual([b[0], expect.stringMatching(/^pl\/another-name-by-now-/)]);
				expect(readFileSync(marker, "utf8")).toBe("xxxx");
			} finally {
				reported();
				removal.held = null;
				await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
			}
		},
		90_000,
	);

	it("a git URL's deleted worktree git no longer lists is found by its own branch, and never by the remote's default one.", async () => {
		const repo = pl.localRepo("url-gone");
		const host = fakeGitHost(pl.workspace);
		try {
			host.serve("url-gone", repo);
			const { id: project } = await pl.api<{ id: string }>("/repositories/source", {
				method: "POST",
				body: { source: host.url("url-gone") },
			});
			const id = await start(project);
			expect((await ended(id)).status).toBe("completed");
			await jobEnded(id);
			const [dir] = (await dirs(id)) as [string];
			const begun = git(dir, "rev-parse", "HEAD");
			const branch = git(dir, "branch", "--show-current");
			git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
			const mine = git(dir, "rev-parse", "HEAD");
			const mirror = git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
			rmSync(dir, { recursive: true, force: true });
			git(mirror, "worktree", "prune");
			const gone = async () =>
				(await pl.api<ThreadRoots>(`/threads/${id}/roots`)).gone.map((g) => [g.from, g.branch, g.head]);
			await followUp(id);
			expect(await gone()).toEqual([["branch", branch, mine]]);

			// As a worktree that had no branch of its own is recorded: with the remote's default one.
			expect(git(mirror, "for-each-ref", "--format=%(refname)", "refs/heads/main")).toBe("refs/heads/main");
			const workspace = JSON.parse((await row(id)).workspace as string);
			workspace.repos[0].branch = "main";
			await (await pl.prisma()).thread.update({ where: { id }, data: { workspace: JSON.stringify(workspace) } });
			expect(await gone()).toEqual([["start", null, begun]]);
		} finally {
			host.restore();
		}
	});

	it("one repository PrismaLens cleaned up does not hide another deleted outside it.", async () => {
		const settings = (retention: string) =>
			pl.api("/settings/run-workspace", {
				method: "PUT",
				body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: retention } },
			});
		await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		const t = await workedThread("cleaned");
		git(t.a, "commit", "-q", "--allow-empty", "-m", "later");
		const head = git(t.a, "rev-parse", "HEAD");
		writeFileSync(join(t.a, "draft.txt"), "uncommitted");
		await settings("remove-unless-changed");
		try {
			const sent = await followUp(t.id);
			expect({ status: sent.status, body: await sent.text() }).toMatchObject({ status: 202 });
			await eventually(
				async () => {
					const { status, error } = await row(t.id);
					return { status, error, b: existsSync(t.b) };
				},
				(now) => now.status === "completed" && !now.b,
				"the clean worktree to be removed",
				40_000,
			);
			expect(existsSync(t.a)).toBe(true);
			rmSync(t.a, { recursive: true, force: true });

			await followUp(t.id);
			expect((await row(t.id)).endReason).toBe("folder_gone");
			const read = await pl.api<ThreadRoots>(`/threads/${t.id}/roots`);
			expect(read.gone.map((g) => [g.name, g.from, g.head])).toEqual([["a", "branch", head]]);
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it("a worktree another thread works in stays when its own thread's turn ends, and the one nobody uses goes.", async () => {
		const t = await workedThread("lender");
		const p = await plainProject("borrower");
		const other = await start(p.id, { workIn: "checkout", roots: [{ memberId: p.b.id }] });
		await ended(other);
		// The other thread now works in this one's folder, as a thread that chose an existing worktree does.
		const was = JSON.parse((await row(other)).workspace ?? "null") as unknown;
		const moved = JSON.parse(JSON.stringify(was), (_key, v) => (v === p.b.path ? t.b : v)) as unknown;
		const prisma = await pl.prisma();
		await prisma.thread.update({ where: { id: other }, data: { workspace: JSON.stringify(moved) } });
		expect(await dirs(other)).toEqual([t.b]);
		const settling = async () =>
			((await pl.api(`/threads/${t.id}/settle-preview`)) as { worktrees: { dir: string; action: string; reason?: string }[] }).worktrees.map(
				(w) => [w.dir, w.action, w.reason],
			);
		expect(await settling()).toEqual([
			[t.a, "remove", undefined],
			[t.b, "keep", "Another thread is using it"],
		]);
		const closed = onThreadTerminal(t.id, { script: false, stop: () => {} });
		expect(await settling()).toEqual([
			[t.a, "keep", "A terminal is open in it"],
			[t.b, "keep", "A terminal is open in it"],
		]);
		closed();
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, retention: { kind: "always-remove" } },
		});
		try {
			expect((await followUp(t.id)).status).toBe(202);
			await eventually(
				async () => ({ status: (await row(t.id)).status, a: existsSync(t.a) }),
				(now) => now.status === "completed" && !now.a,
				"the worktree nobody uses to be removed",
				40_000,
			);
			expect(git(t.b, "status", "--porcelain")).toBe("");
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it("a second worktree deleted while the first is being made again is reported, never made again.", async () => {
		const t = await workedThread("two-gone");
		rmSync(t.a, { recursive: true, force: true });
		await followUp(t.id);
		await stopLoopAfter(t.id);
		expect((await continueInNew(t.id)).status).toBe(200);
		rmSync(t.b, { recursive: true, force: true });
		(await loop()).start();
		const done = await ended(t.id);
		expect({ status: done.status, endReason: done.endReason, error: done.error }).toEqual({
			status: "failed",
			endReason: "folder_gone",
			error: `2 of this thread's folders are gone: ${t.a}, ${t.b}.`,
		});
		expect(existsSync(t.b)).toBe(false);
	});

	it("a worktree made again from a later commit comes back at that commit after a clean-up too.", async () => {
		const t = await workedThread("later");
		git(t.b, "commit", "-q", "--allow-empty", "-m", "later");
		const head = git(t.b, "rev-parse", "HEAD");
		rmSync(t.b, { recursive: true, force: true });
		await followUp(t.id);
		expect((await continueInNew(t.id)).status).toBe(200);
		expect((await ended(t.id)).status).toBe("completed");
		expect(git(t.b, "rev-parse", "HEAD")).toBe(head);
		await jobEnded(t.id);

		// What PrismaLens's own clean-up leaves: no folder, no registration, not on the kept list.
		git(t.p.b.path, "worktree", "remove", "--force", "--force", t.b);
		await (await pl.prisma()).thread.update({
			where: { id: t.id },
			data: { keptWorktrees: JSON.stringify([t.a]) },
		});
		expect((await followUp(t.id)).status).toBe(202);
		expect((await ended(t.id)).status).toBe("completed");
		expect(git(t.b, "rev-parse", "HEAD")).toBe(head);
	});

	it("Stop pressed while Continue is being admitted wins: the thread stays stopped and no turn is queued.", async () => {
		const t = await workedThread("stop-race");
		rmSync(t.b, { recursive: true, force: true });
		await followUp(t.id);
		await stopLoopAfter(t.id);
		const jobs = async () => (await pl.prisma()).job.findMany({ where: { threadId: t.id } });
		const before = await jobs();
		const { DispatchService } = await import("./dispatch/dispatch.service.js");
		const real = DispatchService.prototype.resumeThread;
		let stopped = 0;
		vi.spyOn(DispatchService.prototype, "resumeThread").mockImplementation(async function (
			this: InstanceType<typeof DispatchService>,
			...args: Parameters<typeof real>
		) {
			stopped = (await pl.fetchAs("POST", `/threads/${t.id}/stop-gone`, {})).status;
			return real.apply(this, args);
		});
		const refused = await continueInNew(t.id);
		expect(stopped).toBe(200);
		expect({ status: refused.status, message: refused.body.message }).toEqual({
			status: 409,
			message: "This thread was stopped, or is already working.",
		});
		const now = await row(t.id);
		expect({ status: now.status, endReason: now.endReason }).toEqual({ status: "cancelled", endReason: null });
		expect(await jobs()).toEqual(before);
	});

	it("a Continue cancelled before it starts leaves the thread waiting for its folder.", async () => {
		const t = await workedThread("cancelled-continue");
		rmSync(t.b, { recursive: true, force: true });
		await followUp(t.id);
		await stopLoopAfter(t.id);
		expect((await continueInNew(t.id)).status).toBe(200);
		expect((await pl.fetchAs("POST", `/threads/${t.id}/cancel`, {})).status).toBe(200);
		const now = await ended(t.id);
		expect({ status: now.status, endReason: now.endReason, error: now.error }).toEqual({
			status: "failed",
			endReason: "folder_gone",
			error: `The folder ${t.b} is gone.`,
		});
	});

	it("a deleted worktree git no longer lists comes back from its branch.", async () => {
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: DEFAULT_RUN_WORKSPACE_SETTINGS,
		});
		try {
			const t = await workedThread("pruned");
			git(t.b, "commit", "-q", "--allow-empty", "-m", "later");
			const head = git(t.b, "rev-parse", "HEAD");
			const branch = git(t.b, "rev-parse", "--abbrev-ref", "HEAD");
			rmSync(t.b, { recursive: true, force: true });
			git(t.p.b.path, "worktree", "prune");
			await followUp(t.id);
			const read = await pl.api<ThreadRoots>(`/threads/${t.id}/roots`);
			expect(read.gone.map((g) => [g.name, g.from, g.branch, g.head])).toEqual([["b", "branch", branch, head]]);
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});

	it("a repository git cannot read refuses Continue instead of starting at the first commit.", async () => {
		const t = await workedThread("unreadable");
		rmSync(t.b, { recursive: true, force: true });
		await followUp(t.id);
		renameSync(join(t.p.b.path, ".git"), join(t.p.b.path, "git-away"));
		const said = `Git could not read ${t.p.b.path}, so what b held is not known. Check that repository, then try again.`;
		const refused = await continueInNew(t.id);
		expect({ status: refused.status, message: refused.body.message }).toEqual({ status: 409, message: said });
		const read = await pl.fetchAs("GET", `/threads/${t.id}/roots`, undefined);
		expect({ status: read.status, message: ((await read.json()) as { message: string }).message }).toEqual({
			status: 409,
			message: said,
		});
		expect((await row(t.id)).endReason).toBe("folder_gone");
	});

	it("A worktree PrismaLens can't reach is never gone, and continueInNew refuses it.", async () => {
		const drive = join(pl.workspace, "drive");
		const t = await workedThread("unplugged", { location: drive });
		const { worktreeState } = await import("./dispatch/worktree-gone.js");
		rmSync(t.a, { recursive: true, force: true });
		// The root is there and the thread's folder is not: gone.
		expect(await worktreeState(t.a, [drive])).toBe("gone");
		await followUp(t.id);
		expect((await row(t.id)).endReason).toBe("folder_gone");

		const away = await unplug(t.id, drive);
		const read = await pl.api<ThreadRoots>(`/threads/${t.id}/roots`);
		expect({ gone: read.gone, unreachable: read.unreachable }).toEqual({
			gone: [],
			unreachable: [away(t.a), away(t.b)],
		});
		const refused = await continueInNew(t.id);
		expect(refused.status).toBe(409);
		expect(refused.body.message).toBe(
			`PrismaLens can't reach ${away(t.a)}, ${away(t.b)} now. Reconnect the drive, then send again.`,
		);
		expect((await row(t.id)).endReason).toBe("folder_gone");
	});
});

/** The parent's own pl_thread_start call through the MCP gateway. */
async function startChild(threadId: string) {
	const gateway = await pl.gateway();
	const lease = await gateway.lease(threadId, `prismalens-${threadId.slice(0, 8)}`, undefined, {
		subject: "none",
	});
	const res = await gateway.serve(
		threadId,
		new Request(`http://gateway/api/mcp/runs/${threadId}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease?.token}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "pl_thread_start",
					arguments: {
						title: "Check the readme",
						brief: "Read the readme and say what it holds.",
						workspace: { kind: "same_project_fresh" },
						requestId: randomUUID(),
					},
				},
			}),
		}),
	);
	const text = await res.text();
	const data = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}");
	const result = (JSON.parse(data) as { result: { isError?: boolean; content: { text: string }[] } }).result;
	expect(result.content[0]?.text).toContain("/threads/");
}

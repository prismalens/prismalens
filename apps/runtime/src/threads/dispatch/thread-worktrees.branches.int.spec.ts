// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The branch a thread keeps: real git on mkdtemp folders, a real database in the test home. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { recordBranches, recordChangesBase, withPicks } from "./thread-worktrees.js";

vi.setConfig({ testTimeout: 20_000 });

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).trim();

const OLD = new Date("2026-10-01T00:00:00Z");

let prisma: PrismaService;
let root = "";
beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
});
afterAll(async () => {
	await prisma?.$disconnect();
});
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-kept-branch-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A checkout on `branch`, or detached when it is null. */
function checkout(name: string, branch: string | null): string {
	const dir = join(root, name);
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	git(dir, "commit", "-q", "--allow-empty", "-m", "a");
	if (branch) git(dir, "switch", "-q", "-C", branch);
	else git(dir, "switch", "-q", "--detach");
	return dir;
}

const repoAt = (name: string, dir: string, over: Record<string, unknown> = {}) => ({
	name,
	dir,
	sourceKind: "folder",
	url: dir,
	subPath: null,
	connectionId: null,
	head: "abc",
	branch: "main",
	...over,
});
const workspaceOf = (...repos: ReturnType<typeof repoAt>[]) => ({
	layout: "multi",
	cwd: root,
	repos,
});

const thread = (workspace: object) =>
	prisma.thread.create({
		data: { status: "completed", workspace: JSON.stringify(workspace), createdAt: OLD, updatedAt: OLD },
	});
const read = (id: string) => prisma.thread.findUniqueOrThrow({ where: { id } });
const stored = async (id: string) => JSON.parse((await read(id)).workspace as string);

describe("recordBranches", () => {
	it("stores each folder's branch as lastBranch, null when detached, and changes nothing else", async () => {
		const a = repoAt("a", checkout("a", "pl/walk5-notes"));
		const b = repoAt("b", checkout("b", null));
		const { id } = await thread(workspaceOf(a, b));
		const before = await read(id);

		await recordBranches(prisma, id);

		const after = await read(id);
		expect(JSON.parse(after.workspace as string)).toEqual(
			workspaceOf({ ...a, lastBranch: "pl/walk5-notes" } as never, { ...b, lastBranch: null } as never),
		);
		expect({ ...after, workspace: null }).toEqual({ ...before, workspace: null });
		expect(after.updatedAt).toEqual(OLD);
	});

	it("keeps the old lastBranch of a gone folder and of a folder that is no checkout", async () => {
		const plain = join(root, "plain");
		mkdirSync(plain);
		const a = repoAt("a", join(root, "gone"), { lastBranch: "pl/before-gone" });
		const b = repoAt("b", plain, { lastBranch: "pl/before-plain" });
		const c = repoAt("c", checkout("c", "pl/walk5-notes"));
		const { id } = await thread(workspaceOf(a, b, c));

		await recordBranches(prisma, id);

		expect(await stored(id)).toEqual(workspaceOf(a, b, { ...c, lastBranch: "pl/walk5-notes" } as never));
	});

	it("stores the seen values for the repos whose dir matches, without reading folders", async () => {
		const a = repoAt("a", join(root, "gone-a"));
		const b = repoAt("b", join(root, "gone-b"), { lastBranch: "pl/old" });
		const c = repoAt("c", checkout("c", "pl/in-folder"));
		const { id } = await thread(workspaceOf(a, b, c));

		await recordBranches(prisma, id, [
			{ dir: a.dir, branch: "pl/walk5-notes" },
			{ dir: b.dir, branch: null },
			{ dir: join(root, "no-such-repo"), branch: "pl/elsewhere" },
		]);

		expect(await stored(id)).toEqual(
			workspaceOf({ ...a, lastBranch: "pl/walk5-notes" } as never, { ...b, lastBranch: null } as never, c),
		);
		expect((await read(id)).updatedAt).toEqual(OLD);
	});

	/** The real database, with `write` run once between the first read of the row and what follows it. */
	function writingAfterFirstRead(write: () => Promise<unknown>) {
		let written = false;
		const thread = new Proxy(prisma.thread, {
			get(target, key) {
				const real = Reflect.get(target, key);
				if (typeof real !== "function") return real;
				if (!String(key).startsWith("find")) return real.bind(target);
				return async (args: unknown) => {
					const row = await real.call(target, args);
					if (!written) {
						written = true;
						await write();
					}
					return row;
				};
			},
		});
		return new Proxy(prisma, {
			get(target, key) {
				if (key === "thread") return thread;
				const real = Reflect.get(target, key);
				return typeof real === "function" ? real.bind(target) : real;
			},
		});
	}
	const NEWER = new Date("2026-10-02T00:00:00Z");

	it("writes nothing when the workspace was replaced between its read and its write", async () => {
		const { id } = await thread(workspaceOf(repoAt("a", checkout("a", "pl/walk5-notes"))));
		const replacement = JSON.stringify(workspaceOf(repoAt("next", join(root, "next"))));
		let installed: unknown;
		const db = writingAfterFirstRead(async () => {
			installed = await prisma.thread.update({
				where: { id },
				data: { workspace: replacement, updatedAt: NEWER },
			});
		});

		await recordBranches(db, id);

		expect(await read(id)).toEqual(installed);
		expect((await read(id)).workspace).toBe(replacement);
	});

	it("stores the branch and keeps the newer status and time when the thread moved on between its read and its write", async () => {
		const a = repoAt("a", checkout("a", "pl/walk5-notes"));
		const { id } = await thread(workspaceOf(a));
		const db = writingAfterFirstRead(() =>
			prisma.thread.update({ where: { id }, data: { status: "failed", updatedAt: NEWER } }),
		);

		await recordBranches(db, id);

		const after = await read(id);
		expect(JSON.parse(after.workspace as string)).toEqual(workspaceOf({ ...a, lastBranch: "pl/walk5-notes" } as never));
		expect({ status: after.status, updatedAt: after.updatedAt }).toEqual({ status: "failed", updatedAt: NEWER });
	});
});

describe("recordChangesBase", () => {
	it("keeps the branch picked for one repository, without counting as activity, and null removes it", async () => {
		const a = repoAt("a", join(root, "a"));
		const b = repoAt("b", join(root, "b"));
		const { id } = await thread(workspaceOf(a, b));

		await recordChangesBase(prisma, id, "b", "release");
		expect(await stored(id)).toEqual(workspaceOf(a, { ...b, changesBase: "release" } as never));
		expect((await read(id)).updatedAt).toEqual(OLD);

		await recordChangesBase(prisma, id, "b", null);
		expect(await stored(id)).toEqual(workspaceOf(a, b));
	});

	it("a workspace read before a pick takes the stored pick, and drops one removed since", () => {
		const a = repoAt("a", join(root, "a"));
		const b = repoAt("b", join(root, "b"));
		const next = workspaceOf({ ...a, changesBase: "old" } as never, { ...b, head: "def" });
		const now = workspaceOf(a, { ...b, changesBase: "release" } as never);

		expect(JSON.parse(withPicks(JSON.stringify(next), JSON.stringify(now)) as string)).toEqual(
			workspaceOf(a, { ...b, head: "def", changesBase: "release" } as never),
		);
	});
});

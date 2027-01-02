// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A project's own settings and the repositories in its folder, on a real database and real git. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 17_000 }); // slowest test 5333 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "pst-")),
	);
	process.env.PRISMALENS_HOME = path.join(root, "d");
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	/** A folder listed here reads as failed with this error, as a stalled or denied disk does. */
	const unreadable = new Map<string, "timeout" | "denied">();
	return { root, unreadable };
});

vi.mock(import("./folder-browser.js"), async (original) => {
	const real = await original();
	return {
		...real,
		browseFolders: async (raw, opts) => {
			const error = raw ? env.unreadable.get(raw) : undefined;
			return error
				? { ok: false as const, path: raw as string, error }
				: real.browseFolders(raw, opts);
		},
	};
});

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type ProjectValues,
	type RunWorkspaceSettings,
	signToneFor,
} from "@prismalens/wire";
import { startService, stopService } from "../../../test/support/running.js";

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { RepoSourceService } = await import("../../agents/harness/repo-source.service.js");
const { RunWorkspacesService } = await import("../run-workspaces/run-workspaces.service.js");
const { DraftsService } = await import("../../threads/composer/drafts.service.js");
const { ProjectSettingsService } = await import("./project-settings.service.js");
const { RepositoriesService } = await import("./repositories.service.js");
const { telemetryStub } = await import("../../../test/factories/index.js");
const {
	addRunWorktree,
	bindRun,
	runWorktreeDir,
	settingsFor,
	unbindRun,
} = await import("../../agents/harness/run-worktree.js");

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.email=t@t.local", "-c", "user.name=T", ...args],
		{ cwd, encoding: "utf8" },
	).trim();

let n = 0;
/** A fresh folder of its own for one test. */
function folder(...parts: string[]): string {
	const dir = join(env.root, "w", String(n), ...parts);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function repo(...parts: string[]): string {
	const dir = folder(...parts);
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "v1");
	git(dir, "add", "a.txt");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

/** A repository's top folder as git names it, which is how adding a project stores it. */
const top = (dir: string) => git(dir, "rev-parse", "--show-toplevel");

let prisma: InstanceType<typeof PrismaService>;
let workspaces: InstanceType<typeof RunWorkspacesService>;
let service: InstanceType<typeof ProjectSettingsService>;

/** The logo "found" for every project; the real finder would reach the network. */
let foundLogo: string | undefined;
const icons = {
	view: () => ({ iconUrl: foundLogo, iconSource: "monogram" as const }),
} as unknown as ConstructorParameters<typeof ProjectSettingsService>[3];

/** New services over the same database, loaded as at boot. */
async function restart() {
	if (workspaces) await stopService(workspaces);
	workspaces = new RunWorkspacesService(prisma);
	await startService(workspaces);
	service = new ProjectSettingsService(prisma, workspaces, new RepoSourceService(), icons);
}

async function project(url: string, plain: boolean, name = `p${n}`) {
	const row = await prisma.repository.create({
		data: { sourceKind: "folder", url, fullName: name, plain },
	});
	return row.id;
}

const appSettings = (over: Partial<RunWorkspaceSettings>) =>
	workspaces.setGlobal({ ...DEFAULT_RUN_WORKSPACE_SETTINGS, ...over });

async function appWorkIn(value: "checkout" | "worktree") {
	const json = JSON.stringify({ settleAfterDays: 7, newThreadsWorkIn: value });
	await prisma.setting.upsert({
		where: { key: "threads.list" },
		create: { key: "threads.list", value: json, type: "json", category: "threads" },
		update: { value: json },
	});
}

async function choosing(state: "on" | "off") {
	const key = "preview.choose-repositories";
	const value = String(state === "on");
	await prisma.setting.upsert({
		where: { key },
		create: { key, value, type: "boolean", category: "previews" },
		update: { value },
	});
}

async function revision(id: string) {
	return (await service.get(id)).revision;
}

async function set(id: string, values: Partial<ProjectValues>) {
	return service.update({ id, revision: await revision(id), set: values });
}

const at = (view: { members: { path: string }[] }, path: string) => {
	const found = view.members.find((m) => m.path === path);
	if (!found) throw new Error(`no member at ${path}`);
	return found as Awaited<ReturnType<typeof service.get>>["members"][number];
};

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("../../store/migrator/index.js");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
}, 60_000);

beforeEach(async () => {
	n++;
	env.unreadable.clear();
	foundLogo = undefined;
	await prisma.setting.deleteMany({});
	await restart();
});

afterAll(async () => {
	await stopService(workspaces);
	await prisma.$disconnect();
	rmSync(env.root, { recursive: true, force: true, maxRetries: 5 });
});

describe("project settings", () => {
	it("reset inherits the latest app value after a restart; a project that never overrode follows each change", async () => {
		const a = await project(folder("a"), true, `a${n}`);
		const b = await project(folder("b"), true, `b${n}`);
		await appSettings({ branchPrefix: "one" });
		await set(a, { branchPrefix: "mine" });

		const seen: unknown[] = [];
		for (const app of ["two", "three"]) {
			await appSettings({ branchPrefix: app });
			const viewA = await service.get(a);
			const viewB = await service.get(b);
			seen.push([
				viewA.effective.branchPrefix,
				viewA.app.branchPrefix,
				viewB.effective.branchPrefix,
				viewB.override,
				settingsFor(a).branchPrefix,
				settingsFor(b).branchPrefix,
			]);
		}
		expect(seen).toEqual([
			["mine", "two", "two", {}, "mine", "two"],
			["mine", "three", "three", {}, "mine", "three"],
		]);

		await service.update({ id: a, revision: await revision(a), reset: ["branchPrefix"] });
		await restart();
		const after = await service.get(a);
		expect(after.effective.branchPrefix).toBe("three");
		expect(after.override).toEqual({});
		expect(settingsFor(a).branchPrefix).toBe("three");
	});

	it("an explicit empty value stays the project's own while the app has one; resetting one key leaves the others", async () => {
		const id = await project(folder("p"), true);
		const app = {
			setup: { posix: "app-setup", windows: "app-setup" },
			copyIn: [".env"],
			location: folder("app-location"),
			branchPrefix: "app",
		};
		await appSettings(app);
		const empty = { setup: {}, copyIn: [], location: null, branchPrefix: "" };
		await set(id, empty);
		await restart();

		const view = await service.get(id);
		expect(view.override).toEqual(empty);
		expect(view.effective).toMatchObject(empty);
		expect(settingsFor(id)).toMatchObject(empty);

		const reset = await service.update({ id, revision: view.revision, reset: ["copyIn"] });
		expect(reset.override).toEqual({ setup: {}, location: null, branchPrefix: "" });
		expect(reset.effective).toMatchObject({ setup: {}, copyIn: [".env"], location: null, branchPrefix: "" });
		expect(settingsFor(id)).toMatchObject({ setup: {}, copyIn: [".env"], location: null, branchPrefix: "" });
	});

	it("refuses a second edit from the same revision and keeps the first one's value", async () => {
		const id = await project(folder("p"), true);
		const from = await revision(id);
		const first = await service.update({ id, revision: from, set: { branchPrefix: "first" } });
		expect(first.revision).toBe(from + 1);

		await expect(
			service.update({ id, revision: from, set: { branchPrefix: "second" } }),
		).rejects.toMatchObject({
			status: 409,
			message: "These settings changed somewhere else. Look at them again, then make your change.",
		});
		const view = await service.get(id);
		expect([view.override, view.revision]).toEqual([{ branchPrefix: "first" }, from + 1]);
		expect(settingsFor(id).branchPrefix).toBe("first");
	});

	it("a removed project refuses edits and gets its saved values back when added again", async () => {
		const id = await project(folder("p"), true);
		await set(id, { branchPrefix: "kept" });
		const from = await revision(id);
		await prisma.repository.update({ where: { id }, data: { removedAt: new Date() } });

		await expect(
			service.update({ id, revision: from, set: { branchPrefix: "changed" } }),
		).rejects.toMatchObject({ status: 404, message: "Project not found" });

		await prisma.withRemoved.repository.update({ where: { id }, data: { removedAt: null } });
		await restart();
		const view = await service.get(id);
		expect([view.override, view.revision]).toEqual([{ branchPrefix: "kept" }, from]);
		expect(settingsFor(id).branchPrefix).toBe("kept");
	});

	it("workIn reset goes back to the app's \"New threads work in\"", async () => {
		const id = await project(folder("p"), true);
		await appWorkIn("checkout");
		const own = await set(id, { workIn: "worktree" });
		expect([own.override, own.effective.workIn, own.app.workIn]).toEqual([
			{ workIn: "worktree" },
			"worktree",
			"checkout",
		]);

		const reset = await service.update({ id, revision: own.revision, reset: ["workIn"] });
		expect([reset.override, reset.effective.workIn]).toEqual([{}, "checkout"]);
		expect((await prisma.repository.findUnique({ where: { id } }))?.workIn).toBeNull();

		await appWorkIn("worktree");
		expect((await service.get(id)).effective.workIn).toBe("worktree");
	});

	it("a location edit whose history write fails changes nothing, and the same revision saves it next", async () => {
		const id = await project(folder("history"), true);
		const before = await revision(id);
		const location = folder("history-location");
		const upsert = vi.spyOn(prisma.setting, "upsert").mockRejectedValueOnce(new Error("disk full"));
		try {
			await expect(service.update({ id, revision: before, set: { location } })).rejects.toThrow("disk full");
		} finally {
			upsert.mockRestore();
		}
		const unchanged = await service.get(id);
		const saved = await service.update({ id, revision: before, set: { location } });
		expect([unchanged.revision, "location" in unchanged.override, saved.override.location]).toEqual([
			before,
			false,
			location,
		]);
	});

	it("bindRun with a projectId uses the project's location and branch prefix, without one the app's", async () => {
		const appRoot = folder("app-root");
		const ownRoot = folder("own-root");
		const id = await project(folder("p"), true);
		const bind = async (runId: string, projectId: string | null) => {
			const b = await bindRun(runId, { projectId, project: "My Proj" });
			unbindRun(runId);
			return [b.root, b.branch];
		};

		await appSettings({ location: appRoot });
		expect(await bind("r1", null)).toEqual([appRoot, "pl/my-proj-r1"]);
		expect(await bind("r2", id)).toEqual([appRoot, "pl/my-proj-r2"]);

		await appSettings({ location: appRoot, branchPrefix: "app" });
		await set(id, { location: ownRoot, branchPrefix: "team/sumit" });
		expect(await bind("r4", id)).toEqual([ownRoot, "team/sumit/my-proj-r4"]);
		expect(await bind("r6", null)).toEqual([appRoot, "app/my-proj-r6"]);
	});
});

describe("a saved value that can't be read", () => {
	const APP = { posix: "app-command", windows: "app-command" };
	const savedOn = async (id: string) =>
		JSON.parse((await prisma.repository.findUniqueOrThrow({ where: { id } })).overrides as string);

	it("falls back alone on a project, is named, and stays saved through an edit of another value", async () => {
		const saved = {
			branchPrefix: "mine",
			submodules: "recursive",
			copyIn: ".env",
			setup: { posix: 5 },
			sign: { tone: 3, kind: "hologram" },
		};
		const id = await project(folder("p"), true);
		await prisma.repository.update({
			where: { id },
			data: { overrides: JSON.stringify(saved), workIn: "moon" },
		});
		await restart();
		await appSettings({ setup: APP, copyIn: [".npmrc"] });

		await service.update({ id, revision: await revision(id), set: { branchPrefix: "new" } });
		expect(await savedOn(id)).toEqual({ ...saved, branchPrefix: "new" });
		expect((await prisma.repository.findUniqueOrThrow({ where: { id } })).workIn).toBe("moon");

		const view = await service.get(id);
		expect([...(view.unreadable ?? [])].sort()).toEqual(["copyIn", "setup", "workIn"]);
		expect(view.effective).toMatchObject({
			branchPrefix: "new",
			submodules: "recursive",
			copyIn: [".npmrc"],
			setup: {},
			workIn: "worktree",
		});
		expect(settingsFor(id)).toMatchObject({ branchPrefix: "new", copyIn: [".npmrc"], setup: {} });

		const after = await service.update({
			id,
			revision: await revision(id),
			set: { copyIn: [".env"] },
			reset: ["setup", "workIn"],
		});
		expect(after.unreadable).toBeUndefined();
		const { setup: _, ...left } = saved;
		expect(await savedOn(id)).toEqual({ ...left, branchPrefix: "new", copyIn: [".env"] });
		expect(settingsFor(id).setup).toEqual(APP);
	});

	it("falls back alone on a repository of the project, and stays saved through an edit of another value", async () => {
		const parent = folder("parent");
		const one = repo("parent", "one");
		const id = await project(parent, true);
		await service.scan(id);
		const saved = { setup: { posix: "own", windows: "own" }, teardown: "rm -rf x", copyIn: [".env"] };
		const { id: memberId } = at(await service.get(id), one);
		await prisma.repository.update({
			where: { id },
			data: { members: { update: { where: { id: memberId }, data: { overrides: JSON.stringify(saved) } } } },
		});

		await service.updateMember({ id, memberId, revision: await revision(id), set: { copyIn: [".npmrc"] } });
		const { members } = await prisma.repository.findUniqueOrThrow({ where: { id }, include: { members: true } });
		expect(JSON.parse(members[0]?.overrides as string)).toEqual({ ...saved, copyIn: [".npmrc"] });

		const view = await service.get(id);
		expect([at(view, one).unreadable, at(view, one).override]).toEqual([
			["teardown"],
			{ setup: saved.setup, teardown: {}, copyIn: [".npmrc"] },
		]);
	});

	it("is every value when the saved text is damaged: no app command runs, and an edit keeps the text", async () => {
		const id = await project(folder("p"), true);
		const damaged = '{"branchPrefix":"mi';
		await prisma.repository.update({ where: { id }, data: { overrides: damaged } });
		await restart();
		await appSettings({ setup: APP });

		const all = ["branchPrefix", "copyIn", "location", "setup", "submodules", "teardown"];
		const view = await service.get(id);
		expect([...(view.unreadable ?? [])].sort()).toEqual(all);
		expect(settingsFor(id).setup).toEqual({});

		const after = await service.update({ id, revision: view.revision, set: { branchPrefix: "new" } });
		expect([...(after.unreadable ?? [])].sort()).toEqual(all.slice(1));
		expect(after.effective.branchPrefix).toBe("new");
		expect(JSON.stringify(await savedOn(id))).toContain(JSON.stringify(damaged));
	});
});

describe("repositories in a project's folder", () => {
	it("one project discovers a later clone without expanding a draft", async () => {
		const parent = folder("parent");
		const one = repo("parent", "one");
		const two = repo("parent", "two");
		const id = await project(parent, true);
		const first = await service.scan(id);
		expect(first.members.map((m) => [m.path, m.relative, m.destination])).toEqual([
			[one, "one", "one"],
			[two, "two", "two"],
		]);

		const scope = `new:project:${id}`;
		await new DraftsService(prisma).put({
			scope,
			baseRev: 0,
			generation: 0,
			text: "look at this",
			draftKey: null,
			attachments: [],
			quotes: [],
			references: [],
			choice: {},
		});
		const draft = await prisma.composerDraft.findUnique({ where: { scope } });
		expect(draft?.rev).toBe(1);

		const three = repo("parent", "three");
		const second = await service.scan(id);
		expect(second.members.map((m) => m.path)).toEqual([one, two, three]);
		expect(second.members.slice(0, 2).map((m) => m.id)).toEqual(first.members.map((m) => m.id));
		expect(await prisma.composerDraft.findUnique({ where: { scope } })).toEqual(draft);
	});

	it("reads grouped once a repository besides the folder is found, and the last selection in its saved order", async () => {
		await choosing("on");
		const parent = folder("parent");
		const id = await project(parent, true);
		const empty = await service.scan(id);
		expect([empty.grouped, empty.lastRoots]).toEqual([false, null]);
		repo("parent", "web");
		repo("parent", "api");
		const found = await service.scan(id);
		expect(found.grouped).toBe(true);
		const [api, web] = found.members.map((m) => m.id);
		await prisma.repository.update({
			where: { id },
			data: { lastRoots: JSON.stringify([web, api]) },
		});
		expect((await service.get(id)).lastRoots).toEqual([web, api]);
	});

	it("lists a repository's local branches newest first with the one checked out, and refuses a folder git can't read", async () => {
		const parent = folder("parent");
		const web = repo("parent", "web");
		// Newer than main and later in the alphabet, so only the date order puts it first.
		git(web, "checkout", "-q", "-b", "zeta");
		writeFileSync(join(web, "b.txt"), "v2");
		git(web, "add", "b.txt");
		execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "fix"], {
			cwd: web,
			env: { ...process.env, GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z" },
		});
		git(web, "checkout", "-q", "main");
		const id = await project(parent, true);
		const [member] = (await service.scan(id)).members;
		expect(await service.branches(id, member?.id as string)).toEqual({
			current: "main",
			branches: ["zeta", "main"],
			changes: { staged: 0, unstaged: 0, untracked: 0 },
		});
		writeFileSync(join(web, "a.txt"), "edited");
		expect((await service.branches(id, member?.id as string)).changes).toEqual({
			staged: 0,
			unstaged: 1,
			untracked: 0,
		});
		// a.txt staged then edited again (in both counts), c.txt edited only, new.txt untracked.
		writeFileSync(join(web, "c.txt"), "c");
		git(web, "add", "c.txt");
		git(web, "commit", "-q", "-m", "c");
		writeFileSync(join(web, "a.txt"), "v2");
		git(web, "add", "a.txt");
		writeFileSync(join(web, "a.txt"), "v3");
		writeFileSync(join(web, "c.txt"), "c2");
		writeFileSync(join(web, "new.txt"), "n");
		expect((await service.branches(id, member?.id as string)).changes).toEqual({
			staged: 1,
			unstaged: 2,
			untracked: 1,
		});
		git(web, "checkout", "-q", "--detach");
		expect((await service.branches(id, member?.id as string)).current).toBe(null);
		rmSync(join(web, ".git"), { recursive: true, force: true });
		await expect(service.branches(id, member?.id as string)).rejects.toMatchObject({
			status: 422,
			message: "Git couldn't read this repository.",
		});
	});

	it("leaves the repository choice out of its answers while that preview is off, and brings it back", async () => {
		const id = await project(folder("parent"), true);
		repo("parent", "web");
		const chosen = async () => {
			const { grouped, lastRoots } = await service.scan(id);
			return [grouped, lastRoots];
		};
		// Never chosen counts as off.
		expect(await chosen()).toEqual([undefined, undefined]);
		await choosing("on");
		expect(await chosen()).toEqual([true, null]);
		await choosing("off");
		expect(await chosen()).toEqual([undefined, undefined]);
		await choosing("on");
		expect(await chosen()).toEqual([true, null]);
	});

	it("keeps two clones named api, each with its own destination, and .claude gets no dot", async () => {
		const parent = folder("parent");
		const a = repo("parent", "a", "api");
		const b = repo("parent", "b", "api");
		const claude = repo("parent", ".claude");
		const id = await project(parent, true);
		const view = await service.scan(id);
		expect(view.members.length).toBe(3);
		expect([at(view, a).destination, at(view, b).destination, at(view, claude).destination]).toEqual([
			"a/api",
			"b/api",
			"claude",
		]);
	});

	it("an ignored repository stays ignored across a rescan and a restart", async () => {
		const parent = folder("parent");
		const one = repo("parent", "one");
		const two = repo("parent", "two");
		const id = await project(parent, true);
		const view = await service.scan(id);
		await service.updateMember({ id, memberId: at(view, two).id, revision: view.revision, ignored: true });

		const rescan = await service.scan(id);
		await restart();
		const after = await service.scan(id);
		const members = [
			[one, at(view, one).id, false],
			[two, at(view, two).id, true],
		];
		expect([rescan, after].map((v) => v.members.map((m) => [m.path, m.id, m.ignored]))).toEqual([members, members]);
	});

	it("marks a deleted clone missing, keeps it, and unmarks it when it returns", async () => {
		const parent = folder("parent");
		const one = repo("parent", "one");
		const two = repo("parent", "two");
		const id = await project(parent, true);
		const view = await service.scan(id);
		const state = (v: typeof view) => v.members.map((m) => [m.id, m.path, m.missing]);
		const [first, second] = view.members.map((m) => m.id);

		rmSync(two, { recursive: true, force: true });
		const gone = await service.scan(id);
		expect(state(gone)).toEqual([[first, one, false], [second, two, true]]);
		expect([gone.partial, gone.missing]).toEqual([false, false]);

		repo("parent", "two");
		expect(state(await service.scan(id))).toEqual([[first, one, false], [second, two, false]]);
	});

	// chmod does not stop a read on Windows, so an unreadable folder cannot be set up there.
	it.skipIf(process.platform === "win32")(
		"a repository whose folder cannot be checked answers partial and is left as it was",
		async () => {
			const parent = folder("parent");
			const shut = folder("shut");
			const outside = repo("shut", "lib");
			const id = await project(parent, true);
			await service.addMember(id, outside);
			chmodSync(shut, 0o000);
			let view: Awaited<ReturnType<typeof service.scan>>;
			try {
				view = await service.scan(id);
			} finally {
				chmodSync(shut, 0o755);
			}
			expect([view.partial, view.members.map((m) => [m.path, m.missing])]).toEqual([true, [[outside, false]]]);
		},
	);

	it.each(["timeout", "denied"] as const)(
		"a folder that reads as %s answers partial and marks nothing missing",
		async (error) => {
			const parent = folder("parent");
			const one = repo("parent", "one");
			const deep = repo("parent", "group", "deep");
			const id = await project(parent, true);
			await service.scan(id);
			const state = (v: Awaited<ReturnType<typeof service.get>>) => ({
				partial: v.partial,
				missing: v.missing,
				members: v.members.map((m) => [m.path, m.missing]),
			});
			const unchanged = { partial: true, missing: false, members: [[deep, false], [one, false]] };

			env.unreadable.set(join(parent, "group"), error);
			expect(state(await service.scan(id))).toEqual(unchanged);

			env.unreadable.clear();
			env.unreadable.set(parent, error);
			expect(state(await service.scan(id))).toEqual(unchanged);
		},
	);

	it("a removed project folder sets missing on the project, and keeps its repositories", async () => {
		const parent = folder("parent");
		repo("parent", "one");
		const id = await project(parent, true);
		const view = await service.scan(id);
		const away = `${parent}-away`;
		renameSync(parent, away);

		const gone = await service.scan(id);
		expect([gone.missing, gone.partial]).toEqual([true, false]);
		expect(gone.members.map((m) => [m.id, m.missing])).toEqual([[view.members[0].id, true]]);

		renameSync(away, parent);
		const back = await service.scan(id);
		expect([back.missing, back.members.map((m) => m.missing)]).toEqual([false, [false]]);
	});

	it("adds a repository from outside, refuses the same one by another path and a folder with no git, and removing it leaves the files", async () => {
		const parent = folder("parent");
		const outside = repo("elsewhere", "lib");
		const linked = join(folder("linked"), "lib-wt");
		git(outside, "worktree", "add", "-q", "--detach", linked);
		const bare = folder("no-git");
		const id = await project(parent, true);

		const added = await service.addMember(id, outside);
		expect(added.members.map((m) => [m.path, m.relative, m.added, m.destination])).toEqual([
			[outside, null, true, "lib"],
		]);
		expect(readFileSync(join(outside, "a.txt"), "utf8")).toBe("v1");

		await expect(service.addMember(id, linked)).rejects.toMatchObject({
			status: 409,
			message: `This repository is already here, at ${outside}.`,
		});
		await expect(service.addMember(id, bare)).rejects.toMatchObject({
			status: 400,
			message: `${bare} has no git. Choose a repository's folder.`,
		});
		expect((await service.get(id)).members.map((m) => m.path)).toEqual([outside]);

		await expect(service.removeMember(id, added.members[0].id, added.revision - 1)).rejects.toMatchObject({
			status: 409,
			message: "These settings changed somewhere else. Look at them again, then make your change.",
		});
		expect((await service.get(id)).members.map((m) => m.path)).toEqual([outside]);
		const removed = await service.removeMember(id, added.members[0].id, added.revision);
		expect(removed.members).toEqual([]);
		expect(readFileSync(join(outside, "a.txt"), "utf8")).toBe("v1");
		expect(existsSync(join(outside, ".git"))).toBe(true);
	});

	it("locating a moved git folder keeps id, settings and members, and its worktree works in git again", async () => {
		const old = top(repo("here", "app"));
		const id = await project(old, false);
		await set(id, { branchPrefix: "mine" });
		const view = await service.scan(id);
		expect(view.members.map((m) => [m.path, m.relative])).toEqual([[old, ""]]);

		const runId = `loc${n}`;
		await bindRun(runId, { projectId: id, project: "app" });
		const dest = runWorktreeDir(runId);
		await addRunWorktree(old, dest, git(old, "rev-parse", "HEAD"), runId);
		unbindRun(runId);
		expect(git(dest, "log", "--format=%s")).toBe("init");

		await expect(service.locate(id, old)).rejects.toMatchObject({
			status: 400,
			message: `${old} is still there.`,
		});

		const moved = join(folder("there"), "app");
		renameSync(old, moved);
		expect(() => git(dest, "log", "--format=%s")).toThrow(
			/not a git repository|does not point to a valid repository/,
		);
		const located = await service.locate(id, moved);
		const named = top(moved);

		expect([located.id, located.override, located.missing]).toEqual([id, { branchPrefix: "mine" }, false]);
		expect(located.members.map((m) => [m.id, m.path, m.missing])).toEqual([[view.members[0].id, named, false]]);
		expect((await prisma.repository.findUnique({ where: { id } }))?.url).toBe(named);
		expect(git(dest, "log", "--format=%s")).toBe("init");
		expect(git(dest, "status", "--porcelain")).toBe("");
	});

	it("locating a moved git folder repairs worktrees made before projects were bound and ones that moved with it", async () => {
		const old = top(repo("here", "app"));
		const id = await project(old, false);
		const head = git(old, "rev-parse", "HEAD");
		// Made by git alone, so no PrismaLens record names this project.
		const unbound = join(folder("loose"), "wt");
		git(old, "worktree", "add", "-q", "--detach", unbound, head);
		const inside = join(old, ".worktrees", "wt");
		git(old, "worktree", "add", "-q", "--detach", inside, head);

		const moved = join(folder("there"), "app");
		renameSync(old, moved);
		await service.locate(id, moved);

		const named = top(moved);
		expect([
			git(unbound, "log", "--format=%s"),
			git(join(named, ".worktrees", "wt"), "log", "--format=%s"),
		]).toEqual(["init", "init"]);
	});

	// chmod does not stop a write on Windows, so a refused repair cannot be set up there.
	it.skipIf(process.platform === "win32")(
		"a refused worktree repair fails Locate with the folder saved, and the next scan repairs it",
		async () => {
			const old = top(repo("here", "app"));
			const id = await project(old, false);
			const wt = join(folder("loose"), "wt");
			git(old, "worktree", "add", "-q", "--detach", wt, git(old, "rev-parse", "HEAD"));
			const moved = join(folder("there"), "app");
			renameSync(old, moved);
			const named = top(moved);
			chmodSync(join(wt, ".git"), 0o444);
			chmodSync(wt, 0o555);
			try {
				await expect(service.locate(id, moved)).rejects.toMatchObject({
					status: 500,
					message: expect.stringMatching(
						/^The project now uses .+, but its worktrees could not be repaired: git worktree: repair: [^\n]+\. PrismaLens tries again each time it reads the project's folder\.$/,
					),
				});
			} finally {
				chmodSync(wt, 0o755);
				chmodSync(join(wt, ".git"), 0o644);
			}
			expect((await prisma.repository.findUnique({ where: { id } }))?.url).toBe(named);
			await service.scan(id);
			expect(git(wt, "log", "--format=%s")).toBe("init");
		},
	);

	it("locating a moved parent folder keeps each repository's id and settings", async () => {
		const parent = folder("parent");
		repo("parent", "one");
		const id = await project(parent, true);
		const view = await service.scan(id);
		const memberId = view.members[0].id;
		await service.updateMember({ id, memberId, revision: view.revision, set: { copyIn: [".env"] } });

		const moved = `${parent}-moved`;
		renameSync(parent, moved);
		const located = await service.locate(id, moved);
		expect([located.id, located.missing]).toEqual([id, false]);
		expect(located.members.map((m) => [m.id, m.path, m.missing, m.override])).toEqual([
			[memberId, join(moved, "one"), false, { copyIn: [".env"] }],
		]);
	});

	it("a missing repository located elsewhere keeps its id; one still there is refused", async () => {
		const parent = folder("parent");
		const one = repo("parent", "one");
		const id = await project(parent, true);
		const memberId = (await service.scan(id)).members[0].id;

		await expect(service.locate(id, one, memberId)).rejects.toMatchObject({
			status: 400,
			message: `${one} is still there.`,
		});

		const moved = join(folder("elsewhere"), "one");
		renameSync(one, moved);
		const located = await service.locate(id, moved, memberId);
		expect(located.members.map((m) => [m.id, m.path, m.relative, m.added, m.missing])).toEqual([
			[memberId, moved, null, true, false],
		]);
	});
});

/** A real PNG header, so the bytes are what the type says. */
const PNG = `data:image/png;base64,${Buffer.from("\x89PNG\r\n\x1a\n", "latin1").toString("base64")}`;

const stored = async (id: string) =>
	JSON.parse(
		(await prisma.repository.findUniqueOrThrow({ where: { id } })).overrides ??
			"null",
	);

describe("a project's sign", () => {
	it("saves each kind, and keeps the tone when an icon, emoji or picture is chosen", async () => {
		const id = await project(folder("sign"), true, `sign${n}`);
		foundLogo = "https://x/logo.png";

		const letter = await service.setSign(id, { kind: "letter", tone: 5 });
		const icon = await service.setSign(id, { kind: "icon", icon: "rocket" });
		const emoji = await service.setSign(id, {
			kind: "emoji",
			emoji: "\u{1F680}",
		});
		const picture = await service.setSign(id, { kind: "picture", picture: PNG });
		const logo = await service.setSign(id, { kind: "logo" });

		const base = { tone: 5, foundLogo: "https://x/logo.png" };
		expect([letter, icon, emoji, picture, logo]).toEqual([
			{ ...base, kind: "letter" },
			{ ...base, kind: "icon", icon: "rocket" },
			{ ...base, kind: "emoji", emoji: "\u{1F680}" },
			{ ...base, kind: "picture" },
			{ ...base, kind: "logo" },
		]);
		expect((await stored(id)).sign).toEqual({ tone: 5, kind: "logo" });
	});

	it("an icon chosen with its own tone takes that tone", async () => {
		const id = await project(folder("toned"), true, `toned${n}`);
		await service.setSign(id, { kind: "letter", tone: 5 });
		expect(
			await service.setSign(id, { kind: "icon", icon: "bug", tone: 1 }),
		).toEqual({ kind: "icon", icon: "bug", tone: 1 });
	});

	it("leaves the project's own settings alone, and a later settings edit leaves the sign", async () => {
		const id = await project(folder("both"), true, `both${n}`);
		await set(id, { branchPrefix: "mine" });
		await service.setSign(id, { kind: "letter", tone: 3 });
		expect((await service.get(id)).override).toEqual({ branchPrefix: "mine" });

		await set(id, { branchPrefix: "other" });
		expect((await stored(id)).sign).toEqual({ tone: 3, kind: "letter" });
		await service.update({
			id,
			revision: await revision(id),
			reset: ["branchPrefix"],
		});
		expect(await stored(id)).toEqual({ sign: { tone: 3, kind: "letter" } });
	});

	it("says Project not found for a project that isn't there", async () => {
		await expect(
			service.setSign("00000000-0000-4000-8000-00000000dead", {
				kind: "logo",
			}),
		).rejects.toMatchObject({ status: 404, message: "Project not found" });
	});

	it.each([
		[
			"larger than the limit",
			`data:image/png;base64,${Buffer.concat([Buffer.from("\x89PNG", "latin1"), Buffer.alloc(64 * 1024)]).toString("base64")}`,
		],
		[
			"that is not what it says it is",
			`data:image/png;base64,${Buffer.from("<svg/>").toString("base64")}`,
		],
		["of a type that is not taken", "data:image/svg+xml;base64,PHN2Zy8+"],
		["that is no data URL", "https://x/a.png"],
	])("refuses a picture %s with 400 and keeps the sign", async (_, data) => {
		const id = await project(folder("pic"), true, `pic${n}`);
		await service.setSign(id, { kind: "letter", tone: 2 });

		await expect(
			service.setSign(id, { kind: "picture", picture: data }),
		).rejects.toMatchObject({
			status: 400,
			message: "That picture could not be read. Use a PNG, JPEG or WebP.",
		});
		expect((await stored(id)).sign).toEqual({ tone: 2, kind: "letter" });
	});
});

describe("a project's tone", () => {
	const repositories = () =>
		new RepositoriesService(
			prisma,
			new RepoSourceService(),
			{} as never,
			telemetryStub(),
		);

	it("is kept when the project is added, and is the same after a restart and a rename", async () => {
		const added = await repositories().addSource({ source: folder("toneful") });
		const others = (await prisma.repository.findMany())
			.filter((r) => r.id !== added.id)
			.flatMap((r) => JSON.parse(r.overrides ?? "{}").sign?.tone ?? []);
		const tone = signToneFor("toneful", others);
		expect((await stored(added.id)).sign).toEqual({ tone });

		await prisma.repository.update({
			where: { id: added.id },
			data: { fullName: "renamed" },
		});
		await startService(repositories());
		expect((await stored(added.id)).sign).toEqual({ tone });
	});

	it("is given at start to a project without one, keeping its other settings", async () => {
		const id = await project(folder("old"), true, `old${n}`);
		await prisma.repository.update({
			where: { id },
			data: { overrides: JSON.stringify({ branchPrefix: "kept" }) },
		});

		await startService(repositories());
		const first = await stored(id);
		await startService(repositories());

		expect(Object.keys(first).sort()).toEqual(["branchPrefix", "sign"]);
		expect(first.branchPrefix).toBe("kept");
		expect(Object.keys(first.sign)).toEqual(["tone"]);
		expect(await stored(id)).toEqual(first);
	});
});

describe("opening a project's folder", () => {
	it("opens its own folder, or the one repository asked for, in the editor picked", async () => {
		const dir = folder("open");
		const web = repo("open", "web");
		const id = await project(dir, true, `open${n}`);
		const member = at(await service.scan(id), web);
		const openAt = vi
			.spyOn(workspaces, "openAt")
			.mockResolvedValue({ opened: true, editor: "system" });

		expect(await service.openFolder({ id })).toEqual({ opened: true });
		expect(
			await service.openFolder({ id, memberId: member.id, editor: "system" }),
		).toEqual({ opened: true });

		expect(openAt.mock.calls).toEqual([
			[dir, { editor: undefined }],
			[member.path, { editor: "system" }],
		]);
	});

	it("says Repository not found for a repository the project doesn't have", async () => {
		const id = await project(folder("nomember"), true, `nomember${n}`);
		const openAt = vi.spyOn(workspaces, "openAt");

		await expect(
			service.openFolder({ id, memberId: "nope" }),
		).rejects.toMatchObject({ status: 404, message: "Repository not found" });
		expect(openAt).not.toHaveBeenCalled();
	});
});

describe("where a project's repositories stand", () => {
	it("gives each repository's place in the settings view", async () => {
		const dir = folder("stands");
		repo("stands", "web");
		const id = await project(dir, true, `stands${n}`);

		const view = await service.scan(id);

		expect(view.members.map((m) => m.place)).toEqual([
			{ state: "here", branch: "main" },
		]);
	});
});

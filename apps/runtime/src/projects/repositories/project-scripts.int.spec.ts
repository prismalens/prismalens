// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Saving a project's scripts on the booted app, and what a thread's end does to the running ones. */
import { randomUUID } from "node:crypto";
import { DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { settingsFor } from "../../agents/harness/run-worktree.js";
import { onThreadTerminal } from "../../agents/harness/thread-scripts.js";
import { ThreadRunsService } from "../../threads/runs/thread-runs.service.js";
import { RunWorkspacesService } from "../run-workspaces/run-workspaces.service.js";
import { ThreadLifecycleService } from "../../threads/thread-lifecycle.service.js";
import { RepositoriesService } from "./repositories.service.js";

vi.setConfig({ testTimeout: 20_000 });

const pl = new ScenarioApp();
// A teardown this far off is left alone by the app's own pass; the test ends the thread itself.
const DAY_MS = 86_400_000;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const repositories = () => pl.resolve<RepositoriesService>(RepositoriesService) as RepositoriesService;
const workspaces = () => pl.resolve<RunWorkspacesService>(RunWorkspacesService) as RunWorkspacesService;
const row = async (id: string) => (await pl.prisma()).repository.findUniqueOrThrow({ where: { id } });

async function project(data: Record<string, unknown> = {}) {
	const id = randomUUID();
	await (await pl.prisma()).repository.create({
		data: { id, sourceKind: "url", url: `https://example.test/${id}.git`, fullName: id, ...data },
	});
	return id;
}

const made = { name: "install", command: "pnpm i", moments: ["worktree-made" as const] };
const step = { name: "install", posix: "pnpm i", windows: "pnpm i" };

describe("editScripts", () => {
	it("keeps the other metadata and override values, bumps the revision, and the run path sees it at once", async () => {
		const id = await project({
			metadata: JSON.stringify({ credentialConnectionId: "c1" }),
			overrides: JSON.stringify({ sign: { tone: 4 }, branchPrefix: "mine" }),
		});
		await workspaces().refreshProject(id);
		const before = (await row(id)).settingsRevision;

		const listed = await repositories().editScripts(id, { op: "add", ...made });

		const after = await row(id);
		expect(listed.map((s) => [s.name, s.line])).toEqual([["install", "pnpm i"]]);
		expect(after.settingsRevision).toBe(before + 1);
		expect(JSON.parse(after.metadata ?? "")).toEqual({
			credentialConnectionId: "c1",
			scripts: [{ id: listed[0]?.id, ...made }],
		});
		expect(JSON.parse(after.overrides ?? "")).toEqual({ sign: { tone: 4 }, branchPrefix: "mine" });
		expect(settingsFor(id).scripts).toEqual({ "worktree-made": [step], "worktree-removed": [] });
	});

	it("moves a script to the place PATCH names, 0 included, and the run path takes the new order", async () => {
		const ids = [randomUUID(), randomUUID(), randomUUID()];
		const id = await project({
			metadata: JSON.stringify({
				scripts: ids.map((sid, i) => ({ id: sid, ...made, name: `s${i}` })),
			}),
		});
		await workspaces().refreshProject(id);
		const names = () => settingsFor(id).scripts?.["worktree-made"].map((s) => s.name);
		expect(names()).toEqual(["s0", "s1", "s2"]);

		const listed = await pl.api<{ scripts: { name: string }[] }>(`/repositories/${id}/scripts/${ids[2]}`, {
			method: "PATCH",
			body: { ...made, name: "s2", to: 0 },
		});

		expect(listed.scripts.map((s) => s.name)).toEqual(["s2", "s0", "s1"]);
		expect(names()).toEqual(["s2", "s0", "s1"]);
		await repositories().editScripts(id, { op: "update", scriptId: ids[2] as string, ...made, name: "s2", to: 2 });
		expect(names()).toEqual(["s0", "s1", "s2"]);
	});

	it("lists the app's Setup first, and removing it stops the app's command for this project alone", async () => {
		await workspaces().setGlobal({
			...DEFAULT_RUN_WORKSPACE_SETTINGS,
			setup: { posix: "app-setup", windows: "app-setup" },
		});
		const id = await project();

		const added = await repositories().editScripts(id, { op: "add", ...made });
		expect(added.map((s) => [s.id === "setup" ? s.id : s.name, s.inherited ?? false])).toEqual([
			["setup", true],
			["install", false],
		]);
		const removed = await repositories().editScripts(id, { op: "remove", scriptId: "setup" });

		expect(removed.map((s) => s.name)).toEqual(["install"]);
		expect(settingsFor(id).setup).toEqual({});
		expect(settingsFor(null).setup).toEqual({ posix: "app-setup", windows: "app-setup" });
		await workspaces().setGlobal(DEFAULT_RUN_WORKSPACE_SETTINGS);
	});

	it("holds a project whose only setting is a script with a moment after a restart", async () => {
		const id = await project({
			metadata: JSON.stringify({ scripts: [{ id: randomUUID(), ...made }] }),
		});
		const restarted = new RunWorkspacesService(await pl.prisma());
		await restarted.onModuleInit();

		expect(settingsFor(id).scripts?.["worktree-made"]).toEqual([step]);
		await restarted.onModuleDestroy();
		await workspaces().onModuleInit();
	});

	it("says which edit it refused: an unknown script, a full list, an unknown project", async () => {
		const full = await project({
			metadata: JSON.stringify({
				scripts: Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, name: "n", command: "c" })),
			}),
		});
		const unknown = randomUUID();

		for (const edit of [
			{ op: "remove" as const, scriptId: unknown },
			{ op: "update" as const, scriptId: unknown, ...made },
		])
			await expect(repositories().editScripts(full, edit)).rejects.toMatchObject({
				status: 404,
				message: "Script not found",
			});
		await expect(repositories().editScripts(full, { op: "add", ...made })).rejects.toMatchObject({
			status: 400,
			message: "This project holds 50 scripts already",
		});
		await expect(repositories().editScripts(unknown, { op: "add", ...made })).rejects.toMatchObject({
			status: 404,
			message: "Repository not found",
		});
	});
});

describe("Undo of a removed script", () => {
	const ENDED = { code: "UNDO_ENDED", status: 409, message: "It was removed too long ago to undo. Add it again." };
	const stored = async (id: string) => {
		const after = await row(id);
		return { metadata: JSON.parse(after.metadata ?? "{}"), overrides: JSON.parse(after.overrides ?? "{}") };
	};
	const threeScripts = async () => {
		const ids = [randomUUID(), randomUUID(), randomUUID()] as const;
		const id = await project({
			metadata: JSON.stringify({ scripts: ids.map((sid, i) => ({ id: sid, ...made, name: `s${i}` })) }),
		});
		await workspaces().refreshProject(id);
		return { id, ids };
	};

	it("puts the script back with its id, in its place, over the routes", async () => {
		const { id, ids } = await threeScripts();
		const before = await stored(id);
		const listed = await pl.api<{ scripts: unknown[] }>(`/repositories/${id}/scripts`);

		const removed = await pl.api<{ scripts: { id: string }[]; undo: string }>(`/repositories/${id}/scripts/${ids[1]}`, { method: "DELETE" });
		expect(removed.scripts.map((s) => s.id)).toEqual([ids[0], ids[2]]);

		const restored = await pl.api(`/repositories/${id}/scripts/restore`, { method: "POST", body: { undo: removed.undo } });

		expect(restored).toEqual(listed);
		expect(await stored(id)).toEqual(before);
		expect(settingsFor(id).scripts?.["worktree-made"].map((s) => s.name)).toEqual(["s0", "s1", "s2"]);
	});

	it("refuses a second restore, one for another project, and one after the time ended", async () => {
		const { id, ids } = await threeScripts();
		const other = await project();
		const { undo } = await repositories().removeScript(id, ids[0]);

		await expect(repositories().restoreScript(other, undo)).rejects.toMatchObject(ENDED);
		await repositories().restoreScript(id, undo);
		const before = await stored(id);
		await expect(repositories().restoreScript(id, undo)).rejects.toMatchObject(ENDED);
		expect(await stored(id)).toEqual(before);

		const again = await repositories().removeScript(id, ids[0]);
		const removed = await stored(id);
		const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000 + 1);
		try {
			await expect(repositories().restoreScript(id, again.undo)).rejects.toMatchObject(ENDED);
		} finally {
			later.mockRestore();
		}
		expect(await stored(id)).toEqual(removed);
	});

	it("lets the app's Setup run for the project again, unless it was set again since", async () => {
		await workspaces().setGlobal({
			...DEFAULT_RUN_WORKSPACE_SETTINGS,
			setup: { posix: "app-setup", windows: "app-setup" },
		});
		const id = await project();
		await workspaces().refreshProject(id);

		const first = await repositories().removeScript(id, "setup");
		await repositories().restoreScript(id, first.undo);
		expect((await stored(id)).overrides).toEqual({});
		expect(settingsFor(id).setup).toEqual({ posix: "app-setup", windows: "app-setup" });

		const second = await repositories().removeScript(id, "setup");
		await (await pl.prisma()).repository.update({
			where: { id },
			data: { overrides: JSON.stringify({ setup: { posix: "mine", windows: "mine" } }) },
		});
		await expect(repositories().restoreScript(id, second.undo)).rejects.toMatchObject({
			status: 409,
			message: "Setup was set again since. Remove it first.",
		});
		expect((await stored(id)).overrides).toEqual({ setup: { posix: "mine", windows: "mine" } });
		await workspaces().setGlobal(DEFAULT_RUN_WORKSPACE_SETTINGS);
	});
});

describe("turning the app's Setup into a script on a full list", () => {
	it("says the list is full, not that the listed Setup is unknown", async () => {
		await workspaces().setGlobal({
			...DEFAULT_RUN_WORKSPACE_SETTINGS,
			setup: { posix: "app-setup", windows: "app-setup" },
		});
		const full = await project({
			metadata: JSON.stringify({
				scripts: Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, name: "n", command: "c" })),
			}),
		});

		await expect(
			repositories().editScripts(full, { op: "update", scriptId: "setup", ...made, name: "Other" }),
		).rejects.toMatchObject({ status: 400, message: "This project holds 50 scripts already" });
		await workspaces().setGlobal(DEFAULT_RUN_WORKSPACE_SETTINGS);
	});
});

describe("a thread's running scripts", () => {
	/** A completed thread with a script and a plain shell open in it. */
	async function thread(data: Record<string, unknown> = {}) {
		const id = randomUUID();
		await (await pl.prisma()).thread.create({
			data: { id, status: "completed", harness: "claude-code", title: "t", ...data },
		});
		const script = vi.fn();
		const shell = vi.fn();
		onThreadTerminal(id, { script: true, stop: script });
		onThreadTerminal(id, { script: false, stop: shell });
		return { id, script, shell };
	}
	type Thread = Awaited<ReturnType<typeof thread>>;
	const stops = (...all: Thread[]) => all.map((t) => [t.script.mock.calls.length, t.shell.mock.calls.length]);
	/** Settled, with the teardown that follows the Undo window still to come. */
	const awaitingTeardown = async (t: Thread) => {
		const row = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: t.id } });
		return row.settledAt !== null && (row.teardownAt?.getTime() ?? 0) > Date.now();
	};

	it("are stopped as soon as the thread is settled, its plain shell and another thread's script left running", async () => {
		const a = await thread();
		const b = await thread();

		await pl.api(`/threads/${a.id}/settle`, { method: "POST", body: { settled: true } });

		expect(stops(a, b)).toEqual([[1, 0], [0, 0]]);
		expect(await awaitingTeardown(a)).toBe(true);
	});

	it("are stopped as soon as several threads are settled at once", async () => {
		const a = await thread();
		const b = await thread();
		const other = await thread();
		const { batchId } = await pl.api<{ batchId: string }>("/threads/batch/count", {
			method: "POST",
			body: { action: "settle", ids: [a.id, b.id] },
		});

		await pl.api(`/threads/batch/${batchId}/apply`, { method: "POST", body: {} });

		expect(await awaitingTeardown(a)).toBe(true);
		expect(await awaitingTeardown(b)).toBe(true);
		expect(stops(a, b, other)).toEqual([[1, 0], [1, 0], [0, 0]]);
	});

	const due = () => ({ lastActivityAt: new Date(0), settledAt: new Date(1), teardownAt: new Date(Date.now() + DAY_MS) });

	it("are stopped when a settle takes effect", async () => {
		const a = await thread(due());
		const b = await thread(due());

		await (pl.resolve<ThreadLifecycleService>(ThreadLifecycleService) as ThreadLifecycleService).endThread([a.id], new Date(Date.now() + 2 * DAY_MS));

		expect(stops(a, b)).toEqual([[1, 0], [0, 0]]);
	});

	it("are stopped when the thread is deleted", async () => {
		const a = await thread();
		const b = await thread();

		await (pl.resolve<ThreadRunsService>(ThreadRunsService) as ThreadRunsService).delete(a.id);

		expect(stops(a, b)).toEqual([[1, 0], [0, 0]]);
	});
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadContextSchema } from "@prismalens/wire";
import { afterAll, describe, expect, it, vi } from "vitest";
import { osName, ThreadContextService } from "./thread-context.service.js";

const RUN = "11111111-1111-4111-8111-111111111111";
const folder = mkdtempSync(join(tmpdir(), "pl-context-"));
writeFileSync(
	join(folder, "package.json"),
	JSON.stringify({ scripts: { test: "vitest" } }),
);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const run = (over: Record<string, unknown> = {}) => ({
	id: RUN,
	title: "Why is cart slow",
	status: "completed",
	harness: "claude-code",
	model: "opus",
	effort: "high",
	agentPlan: JSON.stringify([{ content: "Read logs", status: "completed" }]),
	workspace: null,
	scheduleId: null,
	repositoryId: null,
	helperPlace: null,
	repository: null,
	service: null,
	...over,
});

function service(row: ReturnType<typeof run>, opts: { schedule?: unknown; job?: { payload: string } } = {}) {
	const prisma = {
		thread: {
			findUnique: vi.fn(async () => row),
			findMany: vi.fn(async () => [
				{
					id: RUN,
					harness: "claude-code",
					model: "opus",
					status: "completed",
					lastTurnOutcome: "answered",
					endReason: null,
					createdAt: new Date("2026-11-06T00:00:00Z"),
				},
			]),
		},
		schedule: { findUnique: vi.fn(async () => opts.schedule ?? null) },
		job: { findUnique: vi.fn(async () => opts.job ?? null) },
		threadEvent: {
			findFirst: vi.fn(async () => null),
			findMany: vi.fn(async () => [{ event: "{" }]),
		},
	};
	const prs = {
		stored: vi.fn(async () => []),
		ownPrIds: vi.fn(async () => []),
	};
	const workspaces = { listForRun: vi.fn(async () => [{ dir: "/w/kept" }]) };
	return {
		prisma,
		workspaces,
		svc: new ThreadContextService(prisma as never, prs as never, workspaces as never),
	};
}

const parse = (ctx: unknown) => ThreadContextSchema.parse(ctx);

describe("ThreadContextService (#1024 decision 1)", () => {
	it("serves a project thread: machine, agent, plan, lineage and its folder's scripts", async () => {
		const { svc } = service(
			run({
				repositoryId: "r1",
				repository: {
					id: "r1",
					sourceKind: "folder",
					url: folder,
					fullName: "cart",
				},
			}),
		);
		const ctx = parse(await svc.context(RUN, true));
		expect(ctx.kind).toBe("project");
		expect(ctx.machine).toMatchObject({ isHost: true, os: osName() });
		expect(ctx.agent).toEqual({ harness: "claude-code", model: "opus", effort: "high" });
		expect(ctx.plan).toEqual([{ content: "Read logs", status: "completed" }]);
		expect(ctx.lineage[0]).toMatchObject({ outcome: "answered" });
		if (ctx.kind !== "project") throw new Error("kind");
		expect(ctx.project.id).toBe("r1");
		expect(ctx.scripts).toEqual([{ runner: "npm", name: "test", command: "npm run test" }]);
	});

	it("names the agent a thread was started with until its session starts", async () => {
		const asked = { payload: JSON.stringify({ harness: "codex" }) };
		const agent = async (row: ReturnType<typeof run>, job?: { payload: string }) =>
			parse(await service(row, { job }).svc.context(RUN, true)).agent.harness;
		expect(await agent(run({ harness: null }), asked)).toBe("codex");
		expect(await agent(run({ harness: null }))).toBeNull();
		expect(await agent(run({ harness: "claude-code" }), asked)).toBe("claude-code");
	});

	it("marks a workspace folder that is off the disk as missing, and only that one", async () => {
		const repo = (name: string, dir: string) => ({
			name,
			dir,
			sourceKind: "folder",
			url: dir,
			subPath: null,
			connectionId: null,
			head: "a".repeat(40),
			branch: "main",
			services: [],
		});
		const workspace = JSON.stringify({
			layout: "multi",
			cwd: folder,
			repos: [repo("there", folder), repo("gone", join(folder, "gone"))],
		});
		const ctx = parse(await service(run({ workspace })).svc.context(RUN, true));
		expect(ctx.workspace?.repos.map((r) => [r.name, r.missing])).toEqual([
			["there", undefined],
			["gone", true],
		]);
	});

	it("serves a schedule thread with its recurrence, next run and last runs", async () => {
		const { svc } = service(run({ scheduleId: "c1" }), {
			schedule: {
				name: "Daily",
				enabled: true,
				nextRunAt: new Date("2026-11-07T09:00:00Z"),
				recurrence: JSON.stringify({
					type: "cron",
					expr: "0 9 * * *",
					timezone: "UTC",
				}),
			},
		});
		const ctx = parse(await svc.context(RUN, false));
		if (ctx.kind !== "schedule") throw new Error("kind");
		expect(ctx.schedule).toMatchObject({
			name: "Daily",
			nextRunAt: "2026-11-07T09:00:00.000Z",
			recurrence: { type: "cron" },
		});
		expect(ctx.schedule.lastRuns).toHaveLength(1);
	});

	it("serves a schedule whose row is gone", async () => {
		const { svc } = service(run({ scheduleId: "c1" }));
		const ctx = parse(await svc.context(RUN, false));
		expect(ctx.kind === "schedule" && ctx.schedule.name).toBe("Deleted schedule");
	});

	it("serves a no-subject thread with its helper place, and a bad plan as none", async () => {
		const { svc } = service(run({ helperPlace: "schedules", agentPlan: "{" }));
		const ctx = parse(await svc.context(RUN, false));
		expect(ctx.machine.isHost).toBe(false);
		expect(ctx).toMatchObject({ kind: "none", helperPlace: "schedules", plan: null });
	});

	it("offers Undo only for the thread's own worktree, never a folder run's", async () => {
		const repo = (dir: string) => ({
			name: "repo",
			dir,
			sourceKind: "url",
			url: "https://github.com/a/b.git",
			subPath: null,
			connectionId: null,
			head: "abc",
			branch: "fix",
			services: [],
		});
		const own = service(
			run({ workspace: JSON.stringify({ layout: "single", cwd: "/w/r", repos: [repo("/w/r")] }) }),
		);
		const ctx = parse(await own.svc.context(RUN, true));
		expect(ctx.workspace).toMatchObject({
			layout: "single",
			kept: [{ dir: "/w/kept" }],
			repos: [{ branch: "fix", head: "abc", additions: null }],
		});
		const inFolder = service(
			run({ workspace: JSON.stringify({ layout: "folder", cwd: folder, repos: [] }) }),
		);
		const f = parse(await inFolder.svc.context(RUN, true));
		expect(f.workspace?.kept).toEqual([]);
		expect(inFolder.workspaces.listForRun).not.toHaveBeenCalled();
	});

	it("offers no Undo for a thread in the user's own checkout (#1024)", async () => {
		const borrowed = {
			path: folder,
			head: "abc",
			branch: "main",
			dirty: { staged: 0, unstaged: 0, untracked: 0 },
		};
		const inPlace = service(
			run({
				workspace: JSON.stringify({
					layout: "in_place",
					cwd: folder,
					repos: [{ name: "repo", dir: folder, sourceKind: "folder", url: folder, subPath: null, connectionId: null, head: "abc", branch: "main", services: [] }],
					borrowed,
				}),
			}),
		);
		const ctx = parse(await inPlace.svc.context(RUN, true));
		expect(ctx.workspace).toMatchObject({ layout: "in_place", kept: [] });
		expect(inPlace.workspaces.listForRun).not.toHaveBeenCalled();
	});

	it("404s a thread that does not exist", async () => {
		const { svc, prisma } = service(run());
		prisma.thread.findUnique.mockResolvedValueOnce(null as never);
		await expect(svc.context(RUN, false)).rejects.toThrow(/Thread not found/);
	});

	it("names each OS", () => {
		expect(osName("win32")).toBe("windows");
		expect(osName("darwin")).toBe("macos");
		expect(osName("linux")).toBe("linux");
		expect(osName("aix")).toBe("other");
	});
});

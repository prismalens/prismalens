// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** GET /threads/projects: what each project's threads are doing, on the booted app. */
import { randomUUID } from "node:crypto";
import type { ProjectActivities } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { runDirFor } from "../../infrastructure/dispatch/investigation-run.js";

vi.setConfig({ testTimeout: 20_000 });

const pl = new ScenarioApp();
const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});
beforeEach(async () => {
	const prisma = await pl.prisma();
	await prisma.investigation.deleteMany();
	await prisma.repository.deleteMany();
});

async function project(name: string) {
	const row = await (await pl.prisma()).repository.create({
		data: { sourceKind: "folder", url: `/pl-none/${name}`, fullName: name },
	});
	return row.id;
}

async function thread(
	repositoryId: string | null,
	over: Record<string, unknown> = {},
) {
	const id = randomUUID();
	await (await pl.prisma()).investigation.create({
		data: {
			id,
			repositoryId,
			kind: "chat",
			status: "completed",
			harness: "claude-code",
			title: "a thread",
			lastTurnOutcome: "answered",
			createdAt: ago(3),
			completedAt: ago(3),
			lastVisitedAt: new Date(),
			workspace: JSON.stringify({
				layout: "unmapped",
				cwd: runDirFor(id),
				repos: [],
			}),
			...over,
		},
	});
	return id;
}

async function pull(
	threadId: string,
	number: number,
	over: Record<string, unknown> = {},
) {
	await (await pl.prisma()).pullRequest.create({
		data: {
			investigationId: threadId,
			host: "github",
			repo: "acme/shop",
			url: `https://github.com/acme/shop/pull/${number}`,
			number,
			title: `change ${number}`,
			state: "open",
			source: "agent",
			createdAt: ago(1),
			...over,
		},
	});
}

const read = async () =>
	(await pl.api<ProjectActivities>("/threads/projects")).projects.sort((a, b) =>
		a.repositoryId.localeCompare(b.repositoryId),
	);

const checks = (state: string) =>
	JSON.stringify({ state, total: 1, failed: 0, pending: 0 });

describe("GET /threads/projects", () => {
	it("counts the threads that wait and that work, and takes the newest activity as last use", async () => {
		const shop = await project("shop");
		// Failed and not yet opened: it needs the person.
		const failedAt = ago(2);
		await thread(shop, {
			status: "failed",
			lastTurnOutcome: null,
			completedAt: failedAt,
			lastVisitedAt: null,
		});
		const startedAt = ago(1);
		await thread(shop, {
			status: "running",
			startedAt,
			completedAt: null,
			lastTurnOutcome: null,
		});
		await thread(shop);
		// Settled: neither waits nor works.
		await thread(shop, { settledAt: new Date() });
		await thread(null, { status: "running", completedAt: null });

		expect(await read()).toEqual([
			{
				repositoryId: shop,
				lastUsedAt: startedAt.toISOString(),
				waits: 1,
				works: 1,
				pulls: [],
				pullCount: 0,
			},
		]);
	});

	it("lists a project whose threads are all settled, with its last use and nothing waiting", async () => {
		const old = await project("old");
		const completedAt = ago(40);
		await thread(old, { createdAt: ago(41), completedAt, settledAt: ago(39) });

		expect(await read()).toEqual([
			{
				repositoryId: old,
				lastUsedAt: completedAt.toISOString(),
				waits: 0,
				works: 0,
				pulls: [],
				pullCount: 0,
			},
		]);
	});

	it("lists open and draft pull requests once each, the one needing most first", async () => {
		const shop = await project("shop");
		const a = await thread(shop);
		const b = await thread(shop);
		await pull(a, 1, { state: "draft" });
		await pull(a, 2);
		await pull(a, 3, { checks: checks("failing") });
		await pull(a, 4, { review: "changes_requested" });
		await pull(a, 5, { state: "merged" });
		await pull(a, 6, { state: "closed" });
		// Two threads hold the same pull request.
		await pull(b, 2);

		const [got] = await read();

		expect(got?.pulls.map((p) => [p.number, p.tone])).toEqual([
			[3, "failing"],
			[4, "attention"],
			[2, "open"],
			[1, "draft"],
		]);
		expect(got?.pullCount).toBe(4);
		expect(got?.pulls[0]).toEqual({
			url: "https://github.com/acme/shop/pull/3",
			number: 3,
			title: "change 3",
			tone: "failing",
		});
	});

	it("leaves out an archived thread's pull requests", async () => {
		const shop = await project("shop");
		await thread(shop);
		const gone = await thread(shop, { archivedAt: new Date() });
		await pull(gone, 7);

		const [got] = await read();

		expect([got?.pulls, got?.pullCount]).toEqual([[], 0]);
	});
});

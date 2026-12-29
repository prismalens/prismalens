// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import type { RepositoriesService } from "../../projects/repositories/repositories.service.js";
import type { SchedulesService } from "../../automation/schedules/schedules.service.js";
import { AGENT_SHARE, ProposalsService } from "./proposals.service.js";
import type { TreeIo } from "./tree-io.service.js";
import type { TreeSettings } from "./tree-settings.service.js";

const THREAD = "thread-1";
const WHY = "the log names this repo";
const createdAt = new Date("2026-01-01T00:00:00.000Z");

function setup(storedChange?: string) {
	const prisma = {
		proposal: {
			count: vi.fn().mockResolvedValue(0),
			create: vi.fn(async ({ data }: { data: Record<string, string> }) => ({
				id: "p-new",
				...data,
				state: "open",
				outcome: null,
				createdAt,
				decidedAt: null,
			})),
			findFirst: vi.fn().mockResolvedValue(null),
			findUnique: vi.fn().mockResolvedValue(
				storedChange === undefined
					? null
					: {
							id: "p-1",
							threadId: THREAD,
							kind: "project_add",
							change: storedChange,
							why: WHY,
							state: "open",
							outcome: null,
							createdAt,
							decidedAt: null,
						},
			),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
	};
	const io = { record: vi.fn().mockResolvedValue(undefined) };
	const repositories = {
		addNewSource: vi.fn().mockResolvedValue({
			repository: { id: "r-1" },
			syncError: null,
		}),
	};
	const service = new ProposalsService(
		prisma as unknown as PrismaService,
		io as unknown as TreeIo,
		{} as TreeSettings,
		repositories as unknown as RepositoriesService,
		{} as SchedulesService,
	);
	return { service, prisma, repositories };
}

describe("ProposalsService refuses a network share an agent proposed", () => {
	it("AGENT_SHARE tells the user to add the share themselves", () => {
		expect(AGENT_SHARE).toBe(
			"An agent can't add a network share as a project; add it yourself if you meant it.",
		);
	});

	it("propose of a project_add on \\\\host\\share\\repo resolves { error: AGENT_SHARE, invalid: true } and creates 0 proposals", async () => {
		const { service, prisma } = setup();
		await expect(
			service.propose(
				THREAD,
				{ kind: "project_add", source: "\\\\host\\share\\repo" },
				WHY,
			),
		).resolves.toEqual({ error: AGENT_SHARE, invalid: true });
		expect(prisma.proposal.create).toHaveBeenCalledTimes(0);
	});

	it.each([
		process.platform === "win32" ? "C:\\code\\repo" : "/code/repo",
		"https://github.com/a/b.git",
	])(
		"propose of a project_add on %s creates one open proposal with that source",
		async (source) => {
			const { service, prisma } = setup();
			await expect(
				service.propose(THREAD, { kind: "project_add", source }, WHY),
			).resolves.toMatchObject({
				id: "p-new",
				threadId: THREAD,
				kind: "project_add",
				change: { kind: "project_add", source },
				why: WHY,
				state: "open",
			});
			expect(prisma.proposal.create).toHaveBeenCalledTimes(1);
			expect(prisma.proposal.create).toHaveBeenCalledWith({
				data: {
					threadId: THREAD,
					kind: "project_add",
					change: JSON.stringify({ kind: "project_add", source }),
					why: WHY,
				},
			});
		},
	);

	it("apply of a stored project_add on //host/share/repo rejects BAD_REQUEST AGENT_SHARE and calls addNewSource 0 times", async () => {
		const { service, repositories } = setup(
			JSON.stringify({ kind: "project_add", source: "//host/share/repo" }),
		);
		await expect(service.apply(THREAD, "p-1", null)).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: AGENT_SHARE,
		});
		expect(repositories.addNewSource).toHaveBeenCalledTimes(0);
	});
});

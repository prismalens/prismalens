// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../store/prisma/prisma.service.js";
import { RemoteBranchesService } from "./remote-branches.service.js";
import { lsRemoteHead } from "./runs/remote-heads.js";

vi.mock("./runs/remote-heads.js", () => ({
	lsRemoteHead: vi.fn(async () => null),
	remoteHeadOf: () => undefined,
	setRemoteHead: () => {},
}));

describe("remote branch checks", () => {
	it("reads every unsettled thread's branch, however many and however old", async () => {
		const threads = Array.from({ length: 60 }, (_, i) => ({
			updatedAt: new Date(0),
			workspace: JSON.stringify({
				layout: "single",
				cwd: `/w/${i}`,
				repos: [
					{ name: "repo", dir: `/w/${i}`, sourceKind: "folder", url: "", subPath: null, connectionId: null, head: "a".repeat(40), branch: "b" },
				],
			}),
		}));
		const findMany = vi.fn(
			async (args: { take?: number; where: { updatedAt?: { gte: Date } } }) =>
				threads
					.filter((t) => !args.where.updatedAt || t.updatedAt >= args.where.updatedAt.gte)
					.slice(0, args.take),
		);
		const service = new RemoteBranchesService({ thread: { findMany } } as unknown as PrismaService);

		await service.tick();

		expect(vi.mocked(lsRemoteHead).mock.calls.map(([dir]) => dir)).toEqual(
			Array.from({ length: 60 }, (_, i) => `/w/${i}`),
		);
	});
});

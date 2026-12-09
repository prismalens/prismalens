// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service.js";

const steps = vi.hoisted(() => [] as string[]);
vi.mock("@prismalens/config", async (importOriginal) => ({
	...(await importOriginal<typeof import("@prismalens/config")>()),
	disarmForcedExit: () => {},
	releaseWorkspaceLock: () => {
		steps.push("lock released");
		return true;
	},
}));

const { WorkspaceLockShutdownService } = await import(
	"./workspace-lock-shutdown.service.js"
);

describe("WorkspaceLockShutdownService", () => {
	it("releases the workspace lock only after the database has closed", async () => {
		let close: () => void = () => {};
		const prisma = {
			onApplicationShutdown: () =>
				new Promise<void>((resolve) => {
					close = () => {
						steps.push("database closed");
						resolve();
					};
				}),
		} as unknown as PrismaService;

		const shutdown = new WorkspaceLockShutdownService(
			prisma,
		).onApplicationShutdown();
		await Promise.resolve();
		expect(steps).toEqual([]);
		close();
		await shutdown;

		expect(steps).toEqual(["database closed", "lock released"]);
	});
});

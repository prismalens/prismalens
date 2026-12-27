// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireWorkspaceLock, readWorkspaceLock } from "../../host/config/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { WorkspaceLockShutdownService } from "./workspace-lock-shutdown.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 20 ms; 3x, rounded up to the second, at least 5 s (#1154)

let workspace = "";
afterEach(() => {
	rmSync(workspace, { recursive: true, force: true });
});

describe("WorkspaceLockShutdownService", () => {
	it("keeps this workspace's lock held until the database has closed, then frees it", async () => {
		workspace = mkdtempSync(join(tmpdir(), "pl-lock-shutdown-"));
		acquireWorkspaceLock(workspace, { port: 6473 });
		const held = readWorkspaceLock(workspace);
		expect(held?.pid).toBe(process.pid);
		let close: () => void = () => {};
		const prisma = {
			onApplicationShutdown: () =>
				new Promise<void>((resolve) => {
					close = resolve;
				}),
		} as unknown as PrismaService;

		const shutdown = new WorkspaceLockShutdownService(
			prisma,
		).onApplicationShutdown();
		await new Promise((r) => setTimeout(r, 20));
		expect(readWorkspaceLock(workspace)).toEqual(held);

		close();
		await shutdown;
		expect(readWorkspaceLock(workspace)).toBe(null);
	});
});

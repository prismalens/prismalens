// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireWorkspaceLock, readWorkspaceLock } from "../../host/config/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HttpServerHost } from "../../transport/http/server-host.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { WorkspaceLockShutdownService } from "./workspace-lock-shutdown.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 20 ms; 3x, rounded up to the second, at least 5 s (#1154)

let workspace = "";
afterEach(() => {
	rmSync(workspace, { recursive: true, force: true });
});

describe("WorkspaceLockShutdownService", () => {
	it("closes HTTP, then keeps this workspace's lock held until the database has closed", async () => {
		workspace = mkdtempSync(join(tmpdir(), "pl-lock-shutdown-"));
		acquireWorkspaceLock(workspace, { port: 6473 });
		const held = readWorkspaceLock(workspace);
		expect(held?.pid).toBe(process.pid);
		let close: () => void = () => {};
		const closed: string[] = [];
		const prisma = {
			onApplicationShutdown: () =>
				new Promise<void>((resolve) => {
					closed.push("database");
					close = resolve;
				}),
		} as unknown as PrismaService;
		const http = {
			close: async () => {
				closed.push("http");
			},
		} as HttpServerHost;

		const shutdown = new WorkspaceLockShutdownService(
			prisma,
			http,
		).onApplicationShutdown();
		await new Promise((r) => setTimeout(r, 20));
		expect(closed).toEqual(["http", "database"]);
		expect(readWorkspaceLock(workspace)).toEqual(held);

		close();
		await shutdown;
		expect(readWorkspaceLock(workspace)).toBe(null);
	});
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The sweep's log retention over a real 8 MiB+ service.log; too large for the small suite's 1 s budget (#1487). */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import {
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as config from "../../host/config/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { RunWorkspacesService } from "./run-workspaces.service.js";

vi.mock("../../host/config/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof config>();
	return { ...actual, ensureAppDataDir: vi.fn(actual.ensureAppDataDir) };
});

// Only the worktree sweep is stubbed, so no git runs; the rest stays real.
vi.mock("../../agents/harness/run-worktree.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../agents/harness/run-worktree.js")>()),
	sweepRunWorktrees: vi.fn(async () => []),
	cleanOrphanWorktrees: vi.fn(async () => ({ bytes: 0, skipped: [] })),
}));

vi.setConfig({ testTimeout: 5_000 }); // real 8 MiB log; 3x the slowest case, at least 5 s (#1154)

let tmp: string;
let restoreHome: () => void;
let service: RunWorkspacesService;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-logs-"));
	restoreHome = openTestHome(join(tmp, "app")).restore;
	const prisma = {
		withRemoved: { repository: { findMany: async () => [] } },
		setting: {
			findMany: vi.fn(async () => []),
			findUnique: vi.fn(async () => null),
			upsert: vi.fn(async () => ({})),
			deleteMany: vi.fn(async () => ({ count: 0 })),
		},
		service: { findUnique: vi.fn(async () => null) },
		repository: { findMany: vi.fn(async () => []) },
		thread: {
			findMany: vi.fn(async () => []),
			findUnique: vi.fn(async () => null),
		},
	};
	service = new RunWorkspacesService(prisma as unknown as PrismaService);
});

afterEach(() => {
	vi.restoreAllMocks();
	restoreHome();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("RunWorkspacesService log retention", () => {
	it("sweep() caps an oversized logs/service.log, keeping its last 8 MiB in .1, under an open append descriptor (#1487)", async () => {
		const CAP = 8 * 1024 * 1024;
		const logs = join(process.env.PRISMALENS_HOME as string, "logs");
		const log = join(logs, "service.log");
		mkdirSync(logs, { recursive: true });
		const content = Buffer.alloc(CAP + 4096);
		for (let i = 0; i < content.length; i += 4) content.writeUInt32BE(i / 4 + 1, i);
		writeFileSync(log, content);
		const inode = statSync(log, { bigint: true }).ino;
		const fd = openSync(log, "a");
		try {
			await service.sweep();
			writeSync(fd, "after");
		} finally {
			closeSync(fd);
		}

		expect(statSync(log).size).toBe(5);
		expect(readFileSync(log, "utf8")).toBe("after");
		expect(statSync(log, { bigint: true }).ino).toBe(inode);
		expect(statSync(`${log}.1`).size).toBe(CAP);
		expect(readFileSync(`${log}.1`).equals(content.subarray(4096))).toBe(true);
	});

	it("retainFiles() warns and returns 0 when the home cannot be resolved, and a later sweep still runs (#1487)", async () => {
		const { sweepRunWorktrees } = await import("../../agents/harness/run-worktree.js");
		vi.mocked(sweepRunWorktrees).mockClear();
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		vi.mocked(config.ensureAppDataDir).mockImplementationOnce(() => {
			throw new Error("EACCES: home refused");
		});
		try {
			await expect(service.retainFiles()).resolves.toBe(0);
			expect(warn.mock.calls).toEqual([["Could not prune home files: Error: EACCES: home refused"]]);

			const logs = join(process.env.PRISMALENS_HOME as string, "logs");
			mkdirSync(logs, { recursive: true });
			writeFileSync(join(logs, "service.log"), Buffer.alloc(8 * 1024 * 1024 + 1));
			await service.sweep();

			expect(statSync(join(logs, "service.log")).size).toBe(0);
			expect(sweepRunWorktrees).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});
});

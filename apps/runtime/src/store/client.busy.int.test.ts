// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig, resetConfig } from "../host/config/index.js";
import { expect, it, vi } from "vitest";

// #1417: a draft save (read, then write) failed at once while another process held the write lock.
it("a transaction that reads then writes waits for another process's write lock and commits", async () => {
	const workspace = mkdtempSync(join(tmpdir(), "pl-sqlite-busy-tx-"));
	vi.stubEnv("PRISMALENS_HOME", workspace);
	vi.stubEnv("PRISMALENS_DB_SQLITE_TIMEOUT", "8000");
	resetConfig();
	const { prisma } = await import("./client.js");
	let holder: ChildProcess | undefined;
	let holderClosed: Promise<unknown[]> | undefined;
	try {
		await prisma.$executeRaw`CREATE TABLE drafts (scope TEXT PRIMARY KEY, rev INTEGER NOT NULL)`;
		await prisma.$executeRaw`INSERT INTO drafts VALUES ('thread:1', 1)`;
		// POSIX file locks are process-scoped, so the competing writer is its own process.
		holder = spawn(process.execPath, ["-e", `
			const Database = require("better-sqlite3");
			const db = new Database(process.argv[1]);
			db.exec("BEGIN IMMEDIATE");
			process.once("message", () => {
				db.exec("COMMIT");
				db.close();
				process.disconnect();
			});
			process.send("locked");
		`, getConfig().PRISMALENS_DB_URL.replace(/^file:/, "")], {
			stdio: ["ignore", "ignore", "inherit", "ipc"],
			windowsHide: true,
		});
		holderClosed = once(holder, "close");
		const [message] = await once(holder, "message");
		expect(message).toBe("locked");

		const saved = prisma.$transaction(async (tx) => {
			const [row] = await tx.$queryRaw<{ rev: number }[]>`SELECT rev FROM drafts WHERE scope = 'thread:1'`;
			return tx.$executeRaw`UPDATE drafts SET rev = ${row.rev + 1} WHERE scope = 'thread:1'`;
		});
		// Longer than Prisma's default 2 s wait to start a transaction, shorter than the SQLite timeout.
		const released = new Promise((resolve) => setTimeout(resolve, 3000)).then(
			() => holder?.send("release"),
		);

		await expect(saved).resolves.toBe(1);
		await released;
		await expect(holderClosed).resolves.toEqual([0, null]);
		expect(await prisma.$queryRaw`SELECT scope, rev FROM drafts`).toEqual([
			{ scope: "thread:1", rev: 2 },
		]);
	} finally {
		holder?.kill();
		await holderClosed?.catch(() => {});
		await prisma.$disconnect();
		vi.unstubAllEnvs();
		resetConfig();
		rmSync(workspace, { recursive: true, force: true });
	}
	// The database package's timeout: the other process holds the lock for 3 real seconds.
}, 20_000);

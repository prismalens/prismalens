// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { getConfig, resetConfig } from "@prismalens/config";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { PrismaClient } from "./prisma/generated/client.js";
import { SqliteWorkerAdapter } from "./src/sqlite-worker-adapter.js";

it("runs the runtime connection in WAL mode at synchronous NORMAL and commits a write while another connection holds a read snapshot", async () => {
	const workspace = mkdtempSync(join(tmpdir(), "pl-sqlite-read-snapshot-"));
	const file = join(workspace, "prismalens.db");
	const prisma = new PrismaClient({
		adapter: new SqliteWorkerAdapter({
			url: `file:${file}`,
			readonly: false,
			fileMustExist: false,
			timeout: 100,
		}),
	});
	let reader: Database.Database | undefined;
	try {
		await prisma.$executeRaw`CREATE TABLE writes (id INTEGER PRIMARY KEY)`;
		reader = new Database(file, { readonly: true });
		reader.exec("BEGIN");
		const read = reader.prepare("SELECT id FROM writes ORDER BY id");
		expect(read.all()).toEqual([]);
		await expect(prisma.$executeRaw`INSERT INTO writes VALUES (1)`).resolves.toBe(1);
		expect(read.all()).toEqual([]);
		reader.exec("COMMIT");
		expect(read.all()).toEqual([{ id: 1 }]);
		expect(reader.pragma("journal_mode", { simple: true })).toBe("wal");
		expect(await prisma.$queryRaw`PRAGMA synchronous`).toEqual([{ synchronous: 1n }]);
	} finally {
		reader?.close();
		await prisma.$disconnect();
		rmSync(workspace, { recursive: true, force: true });
	}
});

it("keeps the caller responsive during a SQLite busy wait and isolates unrelated writes from rollback", async () => {
	const workspace = mkdtempSync(join(tmpdir(), "pl-sqlite-event-loop-"));
	vi.stubEnv("PRISMALENS_HOME", workspace);
	vi.stubEnv("PRISMALENS_DB_SQLITE_TIMEOUT", "500");
	resetConfig();
	const { prisma } = await import("./client.js");
	let holder: ChildProcess | undefined;
	let holderClosed: Promise<unknown[]> | undefined;
	try {
		await prisma.$executeRaw`CREATE TABLE writes (id INTEGER PRIMARY KEY)`;
		// POSIX file locks are process-scoped. Use a separate process to contend with SQLite.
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
		await expect(
			Promise.race([
				once(holder, "message").then(([message]) => message),
				holderClosed.then(() => {
					throw new Error("SQLite lock holder exited before acquiring the lock");
				}),
			]),
		).resolves.toBe("locked");
		const progress: string[] = [];
		const write = prisma.$executeRaw`INSERT INTO writes (id) VALUES (1)`
			.then()
			.finally(() => progress.push("write settled"));
		const heartbeat = setImmediate().then(() => progress.push("heartbeat"));
		// Keep the lock until SQLite reports contention, so a late write cannot bypass it.
		await expect(write).rejects.toMatchObject({
			code: "P2010",
			meta: { driverAdapterError: { cause: { originalCode: "SQLITE_BUSY" } } },
		});
		await heartbeat;
		expect(progress).toEqual(["heartbeat", "write settled"]);
		holder.send("release");
		await expect(holderClosed).resolves.toEqual([0, null]);
		await expect(prisma.$executeRaw`INSERT INTO writes (id) VALUES (1)`).resolves.toBe(1);
		expect(await prisma.$queryRaw`SELECT id FROM writes`).toEqual([{ id: 1 }]);
		let outsideWrite: Promise<number> | undefined;
		await expect(
			prisma.$transaction(async (tx) => {
				await tx.$executeRaw`INSERT INTO writes (id) VALUES (2)`;
				outsideWrite = prisma.$executeRaw`INSERT INTO writes (id) VALUES (3)`.then();
				await setImmediate();
				throw new Error("rollback only the transaction");
			}),
		).rejects.toThrow("rollback only the transaction");
		await expect(outsideWrite).resolves.toBe(1);
		expect(await prisma.$queryRaw`SELECT id FROM writes ORDER BY id`).toEqual([
			{ id: 1 },
			{ id: 3 },
		]);
		await expect(
			prisma.$transaction(async (tx) => {
				await tx.$executeRaw`INSERT INTO writes (id) VALUES (2)`;
				await tx.$executeRaw`INSERT INTO writes (id) VALUES (1)`;
			}),
		).rejects.toMatchObject({
			code: "P2010",
			meta: {
				driverAdapterError: {
					cause: {
						kind: "UniqueConstraintViolation",
						originalCode: "SQLITE_CONSTRAINT_PRIMARYKEY",
					},
				},
			},
		});
		expect(await prisma.$queryRaw`SELECT id FROM writes ORDER BY id`).toEqual([
			{ id: 1 },
			{ id: 3 },
		]);
	} finally {
		holder?.kill();
		await holderClosed?.catch(() => {});
		await prisma.$disconnect();
		vi.unstubAllEnvs();
		resetConfig();
		rmSync(workspace, { recursive: true, force: true });
	}
});

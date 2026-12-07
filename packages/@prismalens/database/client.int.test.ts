// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { getConfig, resetConfig } from "@prismalens/config";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";

it("releases a competing SQLite write lock while a Prisma write waits and preserves transaction rollback", async () => {
	const workspace = mkdtempSync(join(tmpdir(), "pl-sqlite-event-loop-"));
	vi.stubEnv("PRISMALENS_WORKSPACE_DIR", workspace);
	vi.stubEnv("PRISMALENS_DB_SQLITE_TIMEOUT", "500");
	resetConfig();
	const { prisma } = await import("./client.js");
	const lock = new Database(getConfig().PRISMALENS_DB_URL.replace(/^file:/, ""));
	try {
		await prisma.$executeRaw`CREATE TABLE writes (id INTEGER PRIMARY KEY)`;
		lock.exec("BEGIN IMMEDIATE");
		const write = prisma.$executeRaw`INSERT INTO writes (id) VALUES (1)`.then();
		const release = setImmediate().then(() => lock.exec("COMMIT"));
		const [result] = await Promise.allSettled([write, release]);
		expect(result).toEqual({ status: "fulfilled", value: 1 });
		expect(await prisma.$queryRaw`SELECT id FROM writes`).toEqual([{ id: 1 }]);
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
		expect(await prisma.$queryRaw`SELECT id FROM writes`).toEqual([{ id: 1 }]);
	} finally {
		lock.close();
		await prisma.$disconnect();
		vi.unstubAllEnvs();
		resetConfig();
		rmSync(workspace, { recursive: true, force: true });
	}
});

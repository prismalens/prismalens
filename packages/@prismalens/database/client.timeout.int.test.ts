// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetConfig } from "@prismalens/config";
import { expect, it, vi } from "vitest";

it("a SQLite timeout of 0 still loads the client and runs a transaction", async () => {
	const workspace = mkdtempSync(join(tmpdir(), "pl-sqlite-timeout-0-"));
	vi.stubEnv("PRISMALENS_WORKSPACE_DIR", workspace);
	vi.stubEnv("PRISMALENS_DB_SQLITE_TIMEOUT", "0");
	resetConfig();
	try {
		const { prisma } = await import("./client.js");
		try {
			await expect(
				prisma.$transaction((tx) => tx.$queryRaw`SELECT 1 AS one`),
			).resolves.toEqual([{ one: 1n }]);
		} finally {
			await prisma.$disconnect();
		}
	} finally {
		vi.unstubAllEnvs();
		resetConfig();
		rmSync(workspace, { recursive: true, force: true });
	}
});

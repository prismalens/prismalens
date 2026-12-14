// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PrismaClient } from "./prisma/generated/client.js";
import { SqliteWorkerAdapter } from "./src/sqlite-worker-adapter.js";

export function openReadOnlyDatabase(path: string) {
	return new PrismaClient({
		adapter: new SqliteWorkerAdapter({
			url: `file:${path}`,
			readonly: true,
			fileMustExist: true,
			timeout: 5000,
		}),
	});
}

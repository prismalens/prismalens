// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export { prisma } from "./client.js"; // exports instance of prisma
export * from "./prisma/generated/client.js"; // exports generated types from prisma
export { seedDemoData } from "./prisma/seeds/demo-data.js";
export {
	observeSqliteCalls,
	type SqliteCallDetail,
	type SqliteCallObserver,
} from "./src/sqlite-worker-adapter.js";

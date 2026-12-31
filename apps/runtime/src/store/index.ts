// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export { prisma, refuseConnections } from "./client.js"; // exports instance of prisma
export * from "./generated/client.js"; // exports generated types from prisma
export {
	observeSqliteCalls,
	type SqliteCallDetail,
	type SqliteCallObserver,
} from "./sqlite-worker-adapter.js";

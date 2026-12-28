// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export { closeDatabase, openDatabase, prisma } from "./client.js";
export * from "./generated/client.js"; // exports generated types from prisma
export {
	observeSqliteCalls,
	type SqliteCallDetail,
	type SqliteCallObserver,
} from "./sqlite-worker-adapter.js";

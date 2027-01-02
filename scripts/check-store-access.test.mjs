// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	covered,
	shared,
	tablesOf,
	takesClient,
} from "./check-store-access.mjs";

test("takesClient is true for PrismaService, the root client and the generated client, by any spelling", () => {
	assert.deepEqual(
		[
			'import { PrismaService } from "../store/prisma/prisma.service.js";',
			'import type { PrismaService } from "../store/prisma/prisma.service.js";',
			'import { prisma } from "../../store/index.js";',
			"import { reading } from '../store/client.ts';",
			'import { PrismaClient } from "../store/generated/client.js";',
			'export { prisma } from "./store/index.js";',
			'const db = (await import("../store/index.js")).prisma;',
			'import {\n\tPrisma,\n\ttype Thread,\n} from "../store/index.js";',
		].map(takesClient),
		[true, true, true, true, true, true, true, true],
	);
});

test("takesClient is false for a row's type, a store, Database and the bridge", () => {
	assert.deepEqual(
		[
			'import type { Thread } from "../store/index.js";',
			'export type { Thread } from "../store/index.js";',
			'import { Threads } from "./threads.store.js";',
			'import { Database } from "../store/database.js";',
			'import { fromStore } from "../store/bridge.js";',
			'// import { prisma } from "../store/index.js" was here',
		].map(takesClient),
		[false, false, false, false, false, false],
	);
});

test("covered takes product and script code, and leaves out tests, fixtures, stores and the store's own folder", () => {
	assert.deepEqual(
		[
			"apps/runtime/src/threads/threads.service.ts",
			"apps/runtime/scripts/seed-away.ts",
			"apps/runtime/src/threads/threads.service.int.spec.ts",
			"apps/runtime/src/store/client.int.test.ts",
			"apps/runtime/src/transport/__fixtures__/owner.ts",
			"apps/runtime/src/threads/threads.store.ts",
			"apps/runtime/src/store/prisma/prisma.service.ts",
		].map(covered),
		[true, true, false, false, false, false, false],
	);
});

test("tablesOf names each table a store queries once, a raw write's model included", () => {
	assert.deepEqual(
		tablesOf(
			'read((db) => db.thread.findMany());\nwrite((db) =>\n\tdb.thread.update({}));\nwriteMany("ThreadGroup", (db) => db.$executeRaw`UPDATE`);\nwrite((db) => db.turnInput.create({}));',
		),
		["thread", "threadGroup", "turnInput"],
	);
});

test("shared reports a table two stores query, naming both, and nothing for tables with one store", () => {
	assert.deepEqual(
		shared({
			"b/runs.store.ts":
				"write((db) => db.thread.update({})); read((db) => db.threadEvent.count());",
			"a/threads.store.ts": "read((db) => db.thread.count());",
			"c/inputs.store.ts": "read((db) => db.turnInput.count());",
		}),
		[
			"thread: queried by a/threads.store.ts and b/runs.store.ts; one store owns a table",
		],
	);
});

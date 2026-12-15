// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , pkg, action] = process.argv;
const client = join(pkg, "node_modules/@prismalens/database/dist/index.js");
const { prisma } = await import(pathToFileURL(client).href);
const key = "desktop-smoke";
const value = "persisted";
try {
	if (action === "write") await prisma.setting.create({ data: { key, value } });
	else
		assert.equal(
			(await prisma.setting.findUniqueOrThrow({ where: { key } })).value,
			value,
		);
	console.log(`Packaged SQLite ${action} passed`);
} finally {
	await prisma.$disconnect();
}

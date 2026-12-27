// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, expect, it, vi } from "vitest";

vi.mock("./src/host/config/index.js", () => ({
	getConfig: () => ({ PRISMALENS_DB_URL: "file:/home/data/prismalens.db" }),
}));

const originalArgv = process.argv;
afterEach(() => {
	process.argv = originalArgv;
	vi.resetModules();
});

it("uses the home database when generate is the migration name", async () => {
	process.argv = ["node", "prisma", "migrate", "dev", "--name", "generate"];
	const { default: config } = await import("./prisma.config.js");
	expect(config.datasource?.url).toBe("file:/home/data/prismalens.db");
});

it("uses the generate-only database for generate", async () => {
	process.argv = ["node", "prisma", "generate"];
	const { default: config } = await import("./prisma.config.js");
	expect(config.datasource?.url).toBe("file:./generate-only.db");
});

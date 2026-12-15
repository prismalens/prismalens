// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { resolveMigrationsDir, runMigrations } from "@prismalens/database/migrator";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { PrismaService } from "../prisma/prisma.service.js";
import type { AgentInstallService } from "./agent-install.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 5_000 });

const note = "cancel never returns";
const refusal = `OpenCode 2.5.1 doesn't work with PrismaLens: ${note}.`;
const prisma = new PrismaService();
const install = {
	launchCopies: vi.fn(async () => ({})),
	compatibility: vi.fn(async () => ({
		schema: 1,
		components: { opencode: { ranges: [{ range: ">=2.5.0 <2.6.0", rating: "broken", note, by: "nightly" }], withdrawn: [] } },
	})),
};
const service = new HarnessService(
	prisma,
	undefined,
	undefined,
	undefined,
	undefined,
	undefined,
	install as unknown as AgentInstallService,
);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});

afterAll(async () => {
	await prisma.$disconnect();
});

it("refuses the user's own OpenCode shim replaced by a broken 2.5.1 after a matching 1.19.4 check, unless a person accepts", async () => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const home = (await service.createInstance("opencode", "Own rating")).home;
		const bin = join(home, "own-bin");
		mkdirSync(bin, { recursive: true });
		installFakeAgent(bin, { binaries: ["opencode"], version: "1.19.4" });
		const shim = join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode");
		await service.updateSettings({ agentSource: { opencode: "own" }, binaryPaths: { opencode: shim } });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "1.19.4" });
		expect((await service.runtimeFor("opencode", undefined, { unattended: true })).launch).toMatchObject({
			source: "own",
			command: shim,
		});

		installFakeAgent(bin, { binaries: ["opencode"], version: "2.5.1" });

		const refused = service.runtimeFor("opencode");
		await expect(refused).rejects.toBeInstanceOf(HarnessSettingsError);
		await expect(refused).rejects.toHaveProperty("message", refusal);
		expect((await service.runtimeFor("opencode", undefined, { acceptRating: true })).launch).toMatchObject({
			source: "own",
			command: shim,
		});
		expect(await service.configurationFor("opencode")).toHaveProperty("env", {});
	} finally {
		warn.mockRestore();
	}
}, 30_000);

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { resolveMigrationsDir, runMigrations } from "@prismalens/database/migrator";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { CredentialsService } from "../../modules/integrations/crypto/credentials.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { AgentCompat } from "@prismalens/config/agent-compat";
import type { AgentInstallService } from "./agent-install.service.js";
import { AgentSetupService } from "./agent-setup.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 5_000 });

const note = "cancel never returns";
const refusal = `OpenCode 1.20.1 doesn't work with PrismaLens: ${note}.`;
const prisma = new PrismaService();
const install = {
	launchCopies: vi.fn(async () => ({})),
	compatibility: vi.fn(async (): Promise<AgentCompat> => ({
		schema: 1,
		components: { opencode: { ranges: [{ range: ">=1.20.0 <1.21.0", rating: "broken", note, by: "nightly" }], withdrawn: [] } },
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

it("refuses OpenCode replaced by broken 1.20.1 after checking 1.19.4, but still lists sources and keeps the shared set on an accepted run", async () => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const home = (await service.createInstance("opencode", "Own rating")).home;
		vi.stubEnv("XDG_CONFIG_HOME", home);
		const config = join(home, "opencode");
		mkdirSync(config, { recursive: true });
		const path = join(config, "opencode.json");
		writeFileSync(path, JSON.stringify({ mcp: { docs: { type: "local", command: ["docs-mcp"] } } }));
		const credentials = new CredentialsService({
			get: (key: string) => key === "PRISMALENS_ENCRYPTION_KEY" ? "ab".repeat(32) : undefined,
		} as unknown as ConstructorParameters<typeof CredentialsService>[0]);
		const setup = new AgentSetupService(prisma, service, credentials, new HarnessModelsService());
		const instructions = "Check the release notes.";
		const set = await setup.updateSharedSet({ instructions, instructionsFor: ["opencode"] });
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

		installFakeAgent(bin, { binaries: ["opencode"], version: "1.20.1" });

		const refused = service.runtimeFor("opencode");
		await expect(refused).rejects.toBeInstanceOf(HarnessSettingsError);
		await expect(refused).rejects.toHaveProperty("message", refusal);
		expect((await setup.sharedSources()).filter((source) => source.agent === "opencode")).toEqual([
			{ agent: "opencode", path, key: "docs", transport: "stdio" },
		]);
		expect((await service.runtimeFor("opencode", undefined, { acceptRating: true })).launch).toMatchObject({
			source: "own",
			command: shim,
		});
		expect(await service.configurationFor("opencode")).toHaveProperty("env", {});
		expect(await setup.forRun("opencode", home)).toMatchObject({ instructions, revision: set.revision });
	} finally {
		vi.unstubAllEnvs();
		warn.mockRestore();
	}
}, 30_000);

it.each(["1.19.6", "2.6.7"])("gives the launch the own OpenCode's version %s when a kept check already holds it", async (version) => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	const rated = install.compatibility.getMockImplementation();
	install.compatibility.mockImplementation(async () => ({ schema: 1, components: {} }));
	try {
		const bin = join((await service.createInstance("opencode", `Kept ${version}`)).home, "own-bin");
		mkdirSync(bin, { recursive: true });
		installFakeAgent(bin, { binaries: ["opencode"], version });
		const shim = join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode");
		await service.updateSettings({ agentSource: { opencode: "own" }, binaryPaths: { opencode: shim } });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version });
		expect((await service.runtimeFor("opencode")).launch).toMatchObject({ source: "own", command: shim, version });
	} finally {
		if (rated) install.compatibility.mockImplementation(rated);
		warn.mockRestore();
	}
}, 30_000);

it("refuses OpenCode replaced in place by 2.6.6 after checking 1.19.6, with an empty manifest and even on a person's override", async () => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	const rated = install.compatibility.getMockImplementation();
	install.compatibility.mockImplementation(async () => ({ schema: 1, components: {} }));
	try {
		const bin = join((await service.createInstance("opencode", "In place")).home, "own-bin");
		mkdirSync(bin, { recursive: true });
		installFakeAgent(bin, { binaries: ["opencode"], version: "1.19.6" });
		const shim = join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode");
		await service.updateSettings({ agentSource: { opencode: "own" }, binaryPaths: { opencode: shim } });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "1.19.6" });
		expect((await service.runtimeFor("opencode")).launch).toMatchObject({ source: "own", command: shim });

		installFakeAgent(bin, { binaries: ["opencode"], version: "2.6.6" });

		const fixed = new HarnessSettingsError(
			"OpenCode 2.6.6 doesn't work with PrismaLens: it can't hold your permission level yet. Update it to 2.6.7 or newer with `opencode upgrade`, or use PrismaLens's copy in Settings → Agents → OpenCode.",
		);
		await expect(service.runtimeFor("opencode")).rejects.toStrictEqual(fixed);
		await expect(service.runtimeFor("opencode", undefined, { acceptRating: true })).rejects.toStrictEqual(fixed);
	} finally {
		if (rated) install.compatibility.mockImplementation(rated);
		warn.mockRestore();
	}
}, 30_000);

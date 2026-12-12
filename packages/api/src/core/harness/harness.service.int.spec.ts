// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { agentCommand, HARNESS_REGISTRY } from "@prismalens/config/harness";
import { resolveMigrationsDir, runMigrations } from "@prismalens/database/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { CredentialsService } from "../../modules/integrations/crypto/credentials.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 870 ms; 3x, rounded up to the second, at least 5 s (#1154)

const prisma = new PrismaService();
const credentials = new CredentialsService({
	get: (key: string) =>
		key === "PRISMALENS_ENCRYPTION_KEY" ? "ab".repeat(32) : undefined,
} as ConstructorParameters<typeof CredentialsService>[0]);
const service = new HarnessService(prisma, undefined, undefined, credentials);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});

it("refuses to create an isolated Copilot instance", async () => {
	await expect(service.createInstance("copilot", "Work")).rejects.toThrow(
		new HarnessSettingsError(
			"GitHub Copilot has no isolated instances yet: only its own login runs here.",
		),
	);
});

it("lists an OpenCode instance's note and version refusal, blocks runs and still allows checks", async () => {
	const note = "Own saved logins. Your OpenCode config still applies.";
	const refusal = "OpenCode 2.5.1 isolated instances need the tested 1.19 release.";
	const instance = await service.createInstance("opencode", "OpenCode work");
	expect(instance).toMatchObject({ harness: "opencode", label: "OpenCode work" });
	const bin = join(instance.home, "test-bin");
	mkdirSync(bin, { recursive: true });
	const install = (version: string) =>
		installFakeAgent(bin, { binaries: ["opencode"], version });
	install("2.5.1");
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		await service.updateSettings({
			binaryPaths: { opencode: join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode") },
		});
		const listed = async () =>
			(await service.getStatus()).instances.find(({ id }) => id === instance.id);
		for (const name of Object.keys(process.env)) {
			if (/_API_KEY$/i.test(name)) vi.stubEnv(name, undefined);
		}
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: null });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "2.5.1" });
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: refusal });

		install("1.19.6");
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "1.19.6",
		});
		expect(await listed()).toMatchObject({ note, checked: { version: "1.19.6" }, versionRefusal: null });
		expect(await service.runtimeFor("opencode", instance.id)).toMatchObject({ instanceHome: instance.home });

		install("2.5.1");
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "2.5.1",
		});
		expect(await listed()).toMatchObject({ note, checked: { version: "2.5.1" }, versionRefusal: refusal });
		const failure = service.runtimeFor("opencode", instance.id);
		await expect(failure).rejects.toBeInstanceOf(HarnessSettingsError);
		await expect(failure).rejects.toHaveProperty("message", refusal);
		expect(warn.mock.calls).toEqual([
			["Readiness check for opencode failed: OpenCode 2.5.1 has no switch for its plugins"],
		]);
	} finally {
		vi.unstubAllEnvs();
		warn.mockRestore();
	}
}, 90_000);
afterAll(async () => {
	await prisma.$disconnect();
});

it("reads the legacy Claude config directory setting and hides only the external sign-in action", async () => {
	const instance = await service.createInstance("claude-code", "Work");
	const configDir = join(instance.home, "legacy-external");
	await prisma.setting.create({
		data: {
			key: "HARNESS_ENV",
			type: "encrypted",
			category: "ai",
			value: JSON.stringify({
				"claude-code": { claude_config_dir: credentials.encryptToBase64(configDir) },
			}),
		},
	});

	const status = await service.getStatus();
	const external = status.harnesses.find((row) => row.id === "claude-code");
	expect(external?.envVars.find(({ name }) => name === "claude_config_dir")?.state).toBe("set");
	expect(external?.signIn).toBeNull();
	expect(status.instances.find((row) => row.id === instance.id)?.signIn).toEqual({
		command: agentCommand(HARNESS_REGISTRY["claude-code"], ["auth", "login"], {
			platform: process.platform,
			instanceHome: instance.home,
		}),
	});
});

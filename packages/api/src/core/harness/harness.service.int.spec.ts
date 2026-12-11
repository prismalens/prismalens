// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { agentCommand, HARNESS_REGISTRY } from "@prismalens/config/harness";
import { resolveMigrationsDir, runMigrations } from "@prismalens/database/migrator";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { CredentialsService } from "../../modules/integrations/crypto/credentials.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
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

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
import * as clock from "../clock.js";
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
const openCodeRefusal = "OpenCode 2.5.1 isolated instances need the tested 1.19 release.";
const openCodePluginWarning = "Readiness check for opencode failed: OpenCode 2.5.1 has no switch for its plugins";

async function openCodeInstance(label: string, version: string) {
	const instance = await service.createInstance("opencode", label);
	const bin = join(instance.home, "test-bin");
	mkdirSync(bin, { recursive: true });
	const install = (version: string) =>
		installFakeAgent(bin, { binaries: ["opencode"], version });
	install(version);
	await service.updateSettings({
		binaryPaths: { opencode: join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode") },
	});
	const listed = async () =>
		(await service.getStatus()).instances.find(({ id }) => id === instance.id);
	return { instance, install, listed };
}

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
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const { instance, install, listed } = await openCodeInstance("OpenCode work", "2.5.1");
		expect(instance).toMatchObject({ harness: "opencode", label: "OpenCode work" });
		for (const name of Object.keys(process.env)) {
			if (/_API_KEY$/i.test(name)) vi.stubEnv(name, undefined);
		}
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: null });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "2.5.1" });
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: openCodeRefusal });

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
		expect(await listed()).toMatchObject({ note, checked: { version: "2.5.1" }, versionRefusal: openCodeRefusal });
		const failure = service.runtimeFor("opencode", instance.id);
		await expect(failure).rejects.toBeInstanceOf(HarnessSettingsError);
		await expect(failure).rejects.toHaveProperty("message", openCodeRefusal);
		expect(warn.mock.calls).toEqual([[openCodePluginWarning]]);
	} finally {
		vi.unstubAllEnvs();
		warn.mockRestore();
	}
}, 90_000);

it("lists only host API keys that reach the OpenCode instance under each Settings environment floor", async () => {
	const { listed } = await openCodeInstance("OpenCode environment", "1.19.7");
	try {
		for (const name of Object.keys(process.env)) {
			if (/_API_KEY$/i.test(name)) vi.stubEnv(name, undefined);
		}
		vi.stubEnv("GROQ_API_KEY", "host");
		vi.stubEnv("PRISMALENS_X_API_KEY", "private");
		await service.updateSettings({ strictEnv: false });
		const nonStrict = (await listed())?.note;
		await service.updateSettings({ strictEnv: true });
		const strict = (await listed())?.note;
		expect([nonStrict, strict]).toEqual([
			"Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: GROQ_API_KEY.",
			"Own saved logins. Your OpenCode config still applies.",
		]);
	} finally {
		vi.unstubAllEnvs();
		await service.updateSettings({ strictEnv: false });
	}
}, 90_000);

it("uses a newer external OpenCode check to refuse an instance until a newer supported instance check clears it", async () => {
	const { instance, install, listed } = await openCodeInstance("OpenCode recency", "1.19.7");
	expect(await service.ensureReady("opencode", null)).toEqual({ ready: true });
	const start = clock.now() + 1_000;
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		vi.setSystemTime(start);
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "1.19.7",
		});
		expect(await listed()).toMatchObject({
			checked: { at: new Date(start).toISOString(), version: "1.19.7" },
			versionRefusal: null,
		});

		vi.setSystemTime(start + 1_000);
		install("2.5.1");
		expect(await service.check("opencode")).toMatchObject({
			outcome: "answers-acp",
			version: "2.5.1",
		});
		const status = await service.getStatus();
		expect(status.harnesses.find(({ id }) => id === "opencode")?.checked).toMatchObject({
			at: new Date(start + 1_000).toISOString(),
			version: "2.5.1",
		});
		const afterExternal = status.instances.find(({ id }) => id === instance.id);

		vi.setSystemTime(start + 2_000);
		install("1.19.8");
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "1.19.8",
		});
		const afterInstance = await listed();

		expect([afterExternal, afterInstance]).toMatchObject([
			{
				checked: { at: new Date(start).toISOString(), version: "1.19.7" },
				versionRefusal: openCodeRefusal,
			},
			{
				checked: { at: new Date(start + 2_000).toISOString(), version: "1.19.8" },
				versionRefusal: null,
			},
		]);
	} finally {
		vi.useRealTimers();
	}
}, 90_000);

it("refuses an in-place OpenCode upgrade even with a fresh supported instance check", async () => {
	const { instance, install } = await openCodeInstance("OpenCode in-place upgrade", "1.19.7");
	expect(await service.ensureReady("opencode", null)).toEqual({ ready: true });
	expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
		agentInstance: instance.id,
		outcome: "answers-acp",
		version: "1.19.7",
	});
	install("2.5.1");

	await expect(service.runtimeFor("opencode", instance.id)).rejects.toThrow(
		new HarnessSettingsError(openCodeRefusal),
	);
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

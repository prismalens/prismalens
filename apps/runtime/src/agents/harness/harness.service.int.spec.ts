// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { watch } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { agentCommand, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { Logger } from "../../host/logger/index.js";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import * as clock from "../../host/clock.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 870 ms; 3x, rounded up to the second, at least 5 s (#1154)

const prisma = new PrismaService();
const credentials = new CredentialsService("ab".repeat(32));
const service = new HarnessService(prisma, undefined, undefined, credentials);
const openCodeRefusal = "OpenCode 1.18.5 isolated instances need the tested 1.19 release.";
const openCodePluginWarning = "Readiness check for opencode failed: OpenCode 1.18.5 has no switch for its plugins";
const openCode1192PluginWarning = "Readiness check for opencode failed: OpenCode 1.19.2 has no switch for its plugins";

async function openCodeInstance(label: string, version: string) {
	const instance = await service.createInstance("opencode", label);
	const bin = join(instance.home, "test-bin");
	mkdirSync(bin, { recursive: true });
	const install = (version: string) =>
		installFakeAgent(bin, { binaries: ["opencode"], version });
	const binaryPath = join(bin, process.platform === "win32" ? "opencode.cmd" : "opencode");
	install(version);
	await service.updateSettings({
		binaryPaths: { opencode: binaryPath },
	});
	const listed = async () =>
		(await service.getStatus()).instances.find(({ id }) => id === instance.id);
	return { instance, install, listed, bin, binaryPath };
}

function recordVersionProbe(bin: string, binaryPath: string) {
	const recorder = join(bin, "record-version-probe.mjs");
	copyFileSync(new URL("./__fixtures__/record-version-probe.mjs", import.meta.url), recorder);
	const script = readFileSync(binaryPath, "utf8");
	const entry = `"${process.execPath}" `;
	if (!script.includes(entry)) throw new Error("Fake OpenCode entry point is missing");
	writeFileSync(binaryPath, script.replace(entry, () => `${entry}--import "${pathToFileURL(recorder).href}" `));
	return join(bin, "version-probe.json");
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

it("runs an OpenCode instance's live version probe with its filtered environment and data folder", async () => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const { instance, bin, binaryPath } = await openCodeInstance("OpenCode version environment", "1.19.2");
		await service.updateSettings({ strictEnv: false });
		await vi.waitFor(() => expect(warn.mock.calls).toEqual([[openCode1192PluginWarning]]), 5_000);
		const record = recordVersionProbe(bin, binaryPath);
		vi.stubEnv("OPENCODE_AUTH_CONTENT", "host-auth");
		vi.stubEnv("anthropic_api_key", "host-anthropic");
		vi.stubEnv("PRISMALENS_X", "private");
		vi.stubEnv("XDG_DATA_HOME", join(instance.home, "host-data"));
		vi.stubEnv("GROQ_API_KEY", "host-groq");

		expect(await service.runtimeFor("opencode", instance.id)).toMatchObject({ binaryPath });
		expect(JSON.parse(readFileSync(record, "utf8"))).toEqual({
			version: "1.19.2",
			env: { XDG_DATA_HOME: join(instance.home, "data"), GROQ_API_KEY: "host-groq" },
		});
	} finally {
		vi.unstubAllEnvs();
		warn.mockRestore();
	}
}, 15_000);

it("returns the OpenCode binary it version-checked when settings change during the probe", async () => {
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const { instance, bin, binaryPath: checkedBinary } = await openCodeInstance("OpenCode version snapshot", "1.19.2");
		await vi.waitFor(() => expect(warn.mock.calls).toEqual([[openCode1192PluginWarning]]), 5_000);

		const replacementBin = join(instance.home, "replacement-bin");
		mkdirSync(replacementBin);
		installFakeAgent(replacementBin, { binaries: ["opencode"], version: "1.18.5" });
		const replacementBinary = join(replacementBin, process.platform === "win32" ? "opencode.cmd" : "opencode");
		const record = recordVersionProbe(bin, checkedBinary);
		const release = join(bin, "release-version");
		writeFileSync(join(bin, "pause-version"), "");

		const updateDuringProbe = async () => {
			try {
				for await (const _event of watch(bin, { signal: AbortSignal.timeout(4_000) })) {
					if (existsSync(record)) return await service.updateSettings({ binaryPaths: { opencode: replacementBinary } });
				}
				throw new Error("OpenCode version probe did not reach the gate");
			} finally {
				writeFileSync(release, "");
			}
		};
		const update = updateDuringProbe();
		const [settings, runtime] = await Promise.all([update, service.runtimeFor("opencode", instance.id)]);
		await vi.waitFor(() => expect(warn.mock.calls).toEqual([[openCode1192PluginWarning], [openCodePluginWarning]]), 5_000);
		expect(settings.binaryPaths?.opencode).toBe(replacementBinary);
		expect(JSON.parse(readFileSync(record, "utf8"))).toHaveProperty("version", "1.19.2");
		expect(runtime.binaryPath).toBe(checkedBinary);
		await expect(service.runtimeFor("opencode", instance.id)).rejects.toThrow(new HarnessSettingsError(openCodeRefusal));
	} finally {
		warn.mockRestore();
	}
}, 20_000);

it("lists an OpenCode instance's note and version refusal, blocks runs and still allows checks", async () => {
	const note = "Own saved logins. Your OpenCode config still applies.";
	const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
	try {
		const { instance, install, listed } = await openCodeInstance("OpenCode work", "1.18.5");
		expect(instance).toMatchObject({ harness: "opencode", label: "OpenCode work" });
		for (const name of Object.keys(process.env)) {
			if (/_API_KEY$/i.test(name)) vi.stubEnv(name, undefined);
		}
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: null });
		expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "1.18.5" });
		expect(await listed()).toMatchObject({ note, checked: null, versionRefusal: openCodeRefusal });

		install("1.19.6");
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "1.19.6",
		});
		expect(await listed()).toMatchObject({ note, checked: { version: "1.19.6" }, versionRefusal: null });
		expect(await service.runtimeFor("opencode", instance.id)).toMatchObject({ instanceHome: instance.home });

		install("1.18.5");
		expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
			agentInstance: instance.id,
			outcome: "answers-acp",
			version: "1.18.5",
		});
		expect(await listed()).toMatchObject({ note, checked: { version: "1.18.5" }, versionRefusal: openCodeRefusal });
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
		install("1.18.5");
		expect(await service.check("opencode")).toMatchObject({
			outcome: "answers-acp",
			version: "1.18.5",
		});
		const status = await service.getStatus();
		expect(status.harnesses.find(({ id }) => id === "opencode")?.checked).toMatchObject({
			at: new Date(start + 1_000).toISOString(),
			version: "1.18.5",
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
				checked: null,
				readiness: { state: "incompatible", ready: false },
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

it("keeps the check of an instance's new program when a check of its old one ends after it", async () => {
	const { instance, install, listed, bin, binaryPath } = await openCodeInstance("OpenCode replaced", "1.19.7");
	recordVersionProbe(bin, binaryPath);
	const otherBin = join(instance.home, "other-bin");
	mkdirSync(otherBin);
	const [other] = installFakeAgent(otherBin, { binaries: ["opencode"], version: "1.19.8" });
	writeFileSync(join(bin, "pause-session"), "");
	const old = service.ensureReady("opencode", null, instance.id);
	try {
		await vi.waitFor(() => expect(existsSync(join(bin, "session-held"))).toBe(true), 20_000);
		await service.updateInstance({ id: instance.id, command: `${other}${process.platform === "win32" ? ".cmd" : ""}` });
		await vi.waitFor(async () => expect((await listed())?.checked?.version).toBe("1.19.8"), 20_000);
	} finally {
		writeFileSync(join(bin, "release-session"), "");
	}
	expect(await old).toEqual({ ready: true });
	expect((await listed())?.checked?.version).toBe("1.19.8");

	// The agent's own program is out of the tested range; the instance doesn't run it.
	install("1.18.5");
	expect(await service.check("opencode")).toMatchObject({ outcome: "answers-acp", version: "1.18.5" });
	expect(await listed()).toMatchObject({ checked: { version: "1.19.8" }, versionRefusal: null, readiness: { state: "login-unread" } });
}, 90_000);

it("refuses an in-place OpenCode upgrade even with a fresh supported instance check", async () => {
	const { instance, install } = await openCodeInstance("OpenCode in-place upgrade", "1.19.7");
	expect(await service.ensureReady("opencode", null)).toEqual({ ready: true });
	expect(await service.check("opencode", { instance: instance.id })).toMatchObject({
		agentInstance: instance.id,
		outcome: "answers-acp",
		version: "1.19.7",
	});
	install("1.18.5");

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

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HARNESS_IDS } from "@prismalens/wire/config/harness";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 60_000 });

const prisma = new PrismaService();
const credentials = new CredentialsService("ab".repeat(32));
const service = new HarnessService(prisma, undefined, undefined, credentials);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});

/** A fake OpenCode whose every ACP launch is logged to `spawns.log` and held while `gate` exists. */
function countingAgent(version: string) {
	const bin = mkdtempSync(join(tmpdir(), "check-join-"));
	const [path] = installFakeAgent(bin, { binaries: ["opencode"], version });
	const binaryPath = process.platform === "win32" ? `${path}.cmd` : (path as string);
	const counter = join(bin, "count-acp-spawns.mjs");
	copyFileSync(new URL("./__fixtures__/count-acp-spawns.mjs", import.meta.url), counter);
	const script = readFileSync(binaryPath, "utf8");
	const entry = `"${process.execPath}" `;
	if (!script.includes(entry)) throw new Error("Fake OpenCode entry point is missing");
	writeFileSync(binaryPath, script.replace(entry, () => `${entry}--import "${pathToFileURL(counter).href}" `));
	const spawnLog = join(bin, "spawns.log");
	return {
		bin,
		binaryPath,
		hold: () => writeFileSync(join(bin, "gate"), ""),
		release: () => writeFileSync(join(bin, "release"), ""),
		releaseNth: (n: number) => writeFileSync(join(bin, `release-${readFileSync(spawnLog, "utf8").split("\n")[n]}`), ""),
		spawns: () => (existsSync(spawnLog) ? readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length : 0),
	};
}

async function onlyOpenCode(binaryPath: string) {
	const off = Object.fromEntries(HARNESS_IDS.filter((id) => id !== "opencode").map((id) => [id, true]));
	await service.updateSettings({ binaryPaths: { opencode: binaryPath }, off });
}

/** Settles the settings write's own background probe, so later counts are only what a test starts. */
async function settled(agent: ReturnType<typeof countingAgent>) {
	await service.ensureReady("opencode");
	expect(agent.spawns()).toBe(1);
}

it("joins the startup sweep's in-flight probe: one process, and Check returns the sweep's result", async () => {
	const agent = countingAgent("1.19.6");
	try {
		await onlyOpenCode(agent.binaryPath);
		await settled(agent);
		agent.hold();

		const sweep = service.sweep();
		await vi.waitFor(() => expect(agent.spawns()).toBe(2), 15_000);
		const check = service.check("opencode");
		agent.release();
		const [, result] = await Promise.all([sweep, check]);

		expect(result).toMatchObject({ outcome: "answers-acp", version: "1.19.6" });
		expect(agent.spawns()).toBe(2);
	} finally {
		agent.release();
		rmSync(agent.bin, { recursive: true, force: true });
	}
});

it("a stop that comes before the startup sweep reaches an agent starts no check", async () => {
	const agent = countingAgent("1.19.6");
	try {
		await onlyOpenCode(agent.binaryPath);
		await settled(agent);
		await service.sweep(AbortSignal.abort());
		expect(agent.spawns()).toBe(1);
		await service.sweep();
		expect(agent.spawns()).toBe(2);
	} finally {
		rmSync(agent.bin, { recursive: true, force: true });
	}
});

it("runs Check again, never returning the stale probe, when the instance's launch settings change after the probe started", async () => {
	const first = countingAgent("1.19.6");
	const second = countingAgent("1.19.7");
	try {
		await onlyOpenCode(first.binaryPath);
		await settled(first);
		first.hold();

		const inFlight = service.check("opencode");
		await vi.waitFor(() => expect(first.spawns()).toBe(2), 15_000);
		await service.updateSettings({ binaryPaths: { opencode: second.binaryPath } });
		const result = await service.check("opencode");
		first.release();
		await inFlight;

		expect(result).toMatchObject({ outcome: "answers-acp", version: "1.19.7" });
		expect({ first: first.spawns(), second: second.spawns() }).toEqual({ first: 2, second: 1 });
	} finally {
		first.release();
		rmSync(first.bin, { recursive: true, force: true });
		rmSync(second.bin, { recursive: true, force: true });
	}
});

it("keeps an explicit check shared and shown as checking when an isolated check of the same instance finishes first", async () => {
	const agent = countingAgent("1.19.6");
	const checking = async () => (await service.getStatus()).harnesses.find(({ id }) => id === "opencode")?.checking;
	try {
		await onlyOpenCode(agent.binaryPath);
		await settled(agent);
		agent.hold();

		const explicit = service.check("opencode");
		await vi.waitFor(() => expect(agent.spawns()).toBe(2), 15_000);
		const isolated = service.check("opencode", { requireIsolation: true });
		await vi.waitFor(() => expect(agent.spawns()).toBe(3), 15_000);
		agent.releaseNth(2);
		await isolated;

		expect.soft(await checking()).toBe(true);
		const joined = service.check("opencode");
		agent.release();
		const [first, again] = await Promise.all([explicit, joined]);

		expect(again).toBe(first);
		expect(agent.spawns()).toBe(3);
		expect(await checking()).toBeUndefined();
	} finally {
		agent.release();
		rmSync(agent.bin, { recursive: true, force: true });
	}
});

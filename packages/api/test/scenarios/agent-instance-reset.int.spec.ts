// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homePaths } from "@prismalens/config";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });
const pl = new ScenarioApp();
beforeAll(async () => { await pl.boot(); }, 60_000);
afterAll(async () => { await pl.dispose(); });

it("factory reset removes instances and their homes while preserving external configuration", async () => {
	const external = join(pl.workspace, "external-config");
	mkdirSync(external);
	const sentinel = join(external, "settings.json");
	writeFileSync(sentinel, "external");
	await pl.api("/settings/harness", { method: "PATCH", body: { configDirs: { "claude-code": external } } });
	const instance = await pl.api<{ id: string; home: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label: "Reset" } });
	await pl.api("/settings/harness/check", { method: "POST", body: { id: "claude-code", agentInstance: instance.id } });
	expect(existsSync(instance.home)).toBe(true);
	await pl.api("/settings/danger/factory-reset", { method: "POST", body: { confirmation: "FACTORY RESET" } });
	expect((await pl.api<{ instances: unknown[] }>("/settings/harnesses")).instances).toEqual([]);
	expect(existsSync(dirname(instance.home))).toBe(false);
	expect(readFileSync(sentinel, "utf8")).toBe("external");
});

it("factory reset removes an instance folder without a database row", async () => {
	const folder = homePaths().agentInstance(`c${"z".repeat(24)}`);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "sentinel"), "orphan");
	expect((await pl.api<{ instances: unknown[] }>("/settings/harnesses")).instances).toEqual([]);
	await pl.api("/settings/danger/factory-reset", { method: "POST", body: { confirmation: "FACTORY RESET" } });
	expect(existsSync(folder)).toBe(false);
});

it("factory reset erases stored services and the schedules saved on them", async () => {
	const prisma = await pl.prisma();
	const service = await prisma.$transaction((tx) => tx.service.create({ data: { name: "legacy-service" } }));
	await prisma.schedule.create({
		data: { name: "Legacy", serviceId: service.id, brief: "Old brief", recurrence: "{}", harness: "claude-code", bindingsHash: "old" },
	});
	await pl.api("/settings/danger/factory-reset", { method: "POST", body: { confirmation: "FACTORY RESET" } });
	expect(await prisma.$transaction(async (tx) => [await tx.service.count(), await tx.schedule.count()])).toEqual([0, 0]);
});

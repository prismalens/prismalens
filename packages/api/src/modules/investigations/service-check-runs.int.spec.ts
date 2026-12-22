// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InternalInvestigationResultDto } from "./dto/index.js";
import { runScope, runScopeKey } from "./run-scope.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 816 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-check-runs-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { InvestigationsService } = await import("./investigations.service.js");

let prisma: InstanceType<typeof PrismaService>;
let investigations: InstanceType<typeof InvestigationsService>;
let serviceId: string;

async function check(over: Record<string, unknown> = {}) {
	return prisma.investigation.create({
		data: {
			serviceId,
			scheduleId: "sch-1",
			scheduleRevision: 1,
			status: "running",
			title: "Morning check",
			triggerType: "scheduled",
			...over,
		},
	});
}

const result = (over: Partial<InternalInvestigationResultDto> = {}) =>
	({ status: "completed", summary: "The checkout pool is exhausted.", ...over }) as unknown as InternalInvestigationResultDto;

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
	serviceId = (await prisma.service.create({ data: { name: `checkout-${randomUUID()}` } })).id;
	investigations = new InvestigationsService(
		prisma,
		{ isResetting: () => false, resetGeneration: () => 0, resetSince: () => false } as never,
	);
});

afterAll(async () => {
	await prisma.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
});

beforeEach(async () => {
	await prisma.investigation.deleteMany();
});

describe("a scheduled run's writes (#979)", () => {
	it("cancelling a pending run, and an orphaned one, ends each cancelled", async () => {
		const pending = await check({ status: "pending" });
		const orphan = await check({ status: "running" });

		expect(await investigations.cancelPending(pending.id)).toMatchObject({ status: "cancelled" });
		expect(await investigations.cancelPending(orphan.id)).toMatchObject({
			status: "cancelled",
		});
	});

	it("a result write completes the run", async () => {
		const run = await check();

		const written = await investigations.writeResultWithRelations(run.id, result());

		expect(written).toMatchObject({ status: "completed" });
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("completed");
	});

	it("a failure write ends the run failed with its error", async () => {
		const run = await check();

		const written = await investigations.writeResultWithRelations(run.id, result({ status: "failed", error: "agent crashed" }));

		expect(written).toMatchObject({ status: "failed", error: "agent crashed" });
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: run.id } })).error).toBe("agent crashed");
	});
});

describe("a service check keeps its original scope", () => {
	it("a repeated result write changes nothing", async () => {
		const run = await check();
		const first = await investigations.writeResultWithRelations(run.id, result());

		const again = await investigations.writeResultWithRelations(run.id, result());

		expect(first).toMatchObject({ status: "completed" });
		expect(again).toBeNull();
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("completed");
	});
});

describe("runScope (#979)", () => {
	it("scopes a run by its schedule", () => {
		expect(runScope({ scheduleId: "sch-1" })).toEqual({ scheduleId: "sch-1" });
	});

	it("refuses a run that has neither, instead of matching every run", () => {
		expect(() => runScope({})).toThrow();
		expect(() => runScope({ scheduleId: null })).toThrow();
	});

	it("keys two schedules apart and a run by its id", () => {
		expect(runScopeKey({ scheduleId: "a" })).not.toBe(runScopeKey({ scheduleId: "b" }));
		expect(runScopeKey({ id: "r-1" })).toBe("run:r-1");
	});
});

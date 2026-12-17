// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homePaths } from "@prismalens/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { ModuleRef } from "@nestjs/core";
import { RUNS_IN_FLIGHT } from "../runs-in-flight.js";
import { SettingsService } from "./settings.service.js";

const removal = vi.hoisted(() => ({ failPath: "" }));
vi.mock("@prismalens/config/held-files", async (importOriginal) => {
	const fs = await importOriginal<typeof import("@prismalens/config/held-files")>();
	return { ...fs, rmSync: (path: Parameters<typeof fs.rmSync>[0], options?: Parameters<typeof fs.rmSync>[1]) => {
		if (path === removal.failPath) throw new Error("instance removal failed");
		return fs.rmSync(path, options);
	} };
});

describe("SettingsService (#1066)", () => {
	// The reset removes the workspace's attachment files: keep it off a real workspace.
	let workspace: string;
	beforeEach(() => {
		workspace = mkdtempSync(join(tmpdir(), "pl-reset-"));
		openTestHome(workspace);
	});
	afterEach(() => {
		removal.failPath = "";
		vi.unstubAllEnvs();
		rmSync(workspace, { recursive: true, force: true });
	});

	it("a second factory reset removes a folder left by failed cleanup", async () => {
		const id = `c${"g".repeat(24)}`;
		const folder = homePaths().agentInstance(id);
		mkdirSync(folder, { recursive: true });
		let rows = [id];
		const del = () => ({ deleteMany: vi.fn(async () => ({ count: 0 })) });
		const tx = {
			job: { count: vi.fn(async () => 0) },
			investigation: { ...del(), count: vi.fn(async () => 0) },
			recommendation: del(), prDelivery: del(), prOwnWrite: del(), timelineEntry: del(),
			changeEvent: del(), attachment: del(), incident: del(), alert: del(), event: del(),
			serviceIntegration: del(), serviceDependency: del(), service: del(), connection: del(),
			integration: del(), setting: del(),
			agentInstance: { deleteMany: vi.fn(async () => { const count = rows.length; rows = []; return { count }; }) },
		};
		const prisma = { $transaction: async (cb: (value: typeof tx) => Promise<unknown>) => cb(tx) } as unknown as PrismaService;
		const service = new SettingsService(prisma);
		removal.failPath = folder;
		await expect(service.factoryReset()).rejects.toThrow("instance removal failed");
		expect(rows).toEqual([]);
		expect(existsSync(folder)).toBe(true);
		removal.failPath = "";
		await expect(service.factoryReset()).resolves.toEqual({ success: true, message: "Factory reset complete" });
		expect(existsSync(folder)).toBe(false);
	});

	it("factoryReset runs against a transaction without session, account, verification or user", async () => {
		const fakeTx = {
			job: { count: vi.fn(async () => 0) },
			investigation: {
				count: vi.fn(async () => 0),
				deleteMany: vi.fn(async () => ({ count: 0 })),
			},
			recommendation: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			prDelivery: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			prOwnWrite: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			timelineEntry: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			changeEvent: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			attachment: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			incident: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			alert: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			event: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			serviceIntegration: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			serviceDependency: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			service: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			connection: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			integration: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			setting: { deleteMany: vi.fn(async () => ({ count: 0 })) },
			agentInstance: { deleteMany: vi.fn(async () => ({ count: 0 })) },
		};

		const prisma = {
			agentInstance: { findMany: vi.fn(async () => []) },
			$transaction: vi.fn(
				async (cb: (tx: typeof fakeTx) => Promise<unknown>) => cb(fakeTx),
			),
		} as unknown as PrismaService;

		mkdirSync(join(workspace, "data", "attachments"), { recursive: true });
		const service = new SettingsService(prisma);
		const result = await service.factoryReset();
		expect(existsSync(join(workspace, "data", "attachments"))).toBe(false);
		expect(result).toEqual({ success: true, message: "Factory reset complete" });
		expect(fakeTx.recommendation.deleteMany).toHaveBeenCalled();
		expect(fakeTx.prDelivery.deleteMany).toHaveBeenCalled();
		expect(fakeTx.prOwnWrite.deleteMany).toHaveBeenCalled();
		expect(fakeTx.setting.deleteMany).toHaveBeenCalled();
		expect(fakeTx.agentInstance.deleteMany).toHaveBeenCalled();
		expect("session" in fakeTx).toBe(false);
		expect("account" in fakeTx).toBe(false);
		expect("verification" in fakeTx).toBe(false);
		expect("user" in fakeTx).toBe(false);
	});

	it("resetData also deletes the own-write ledger, which no relation reaches (#1179)", async () => {
		const del = () => ({ deleteMany: vi.fn(async () => ({ count: 0 })) });
		const fakeTx = {
			investigation: { ...del(), count: vi.fn(async () => 0) },
			job: { count: vi.fn(async () => 0) },
			recommendation: del(),
			prDelivery: del(),
			prOwnWrite: del(),
			timelineEntry: del(),
			attachment: del(),
			incident: del(),
			alert: del(),
			event: del(),
		};
		const prisma = {
			agentInstance: { findMany: vi.fn(async () => []) },
			$transaction: vi.fn(
				async (cb: (tx: typeof fakeTx) => Promise<unknown>) => cb(fakeTx),
			),
		} as unknown as PrismaService;
		await new SettingsService(prisma).resetData();
		expect(fakeTx.prOwnWrite.deleteMany).toHaveBeenCalledTimes(1);
	});

	it("resetData and factoryReset refuse while a cancelled run's job still runs, and delete nothing", async () => {
		const del = () => ({ deleteMany: vi.fn(async () => ({ count: 0 })) });
		const fakeTx = {
			// Cancel marks the run at once; its job unwinds after (#1372).
			investigation: { ...del(), count: vi.fn(async () => 0) },
			job: { count: vi.fn(async () => 1) },
			recommendation: del(),
		};
		const prisma = {
			agentInstance: { findMany: vi.fn(async () => []) },
			$transaction: vi.fn(
				async (cb: (tx: typeof fakeTx) => Promise<unknown>) => cb(fakeTx),
			),
		} as unknown as PrismaService;
		const service = new SettingsService(prisma);
		const refusal =
			"1 run(s) are queued or running. Cancel them, or wait for them to finish, then reset.";

		await expect(service.resetData()).rejects.toThrow(refusal);
		await expect(service.factoryReset()).rejects.toThrow(refusal);
		expect(fakeTx.job.count).toHaveBeenCalledWith({
			where: { status: { in: ["pending", "running"] } },
		});
		expect(fakeTx.investigation.deleteMany).not.toHaveBeenCalled();
		expect(fakeTx.recommendation.deleteMany).not.toHaveBeenCalled();
	});

	it("resetData and factoryReset refuse while this process still runs a job the database already shows cancelled, and delete nothing", async () => {
		const del = () => ({ deleteMany: vi.fn(async () => ({ count: 0 })) });
		const fakeTx = {
			// A cancel with no receiver marks the job cancelled while its run still unwinds (#1372).
			investigation: { ...del(), count: vi.fn(async () => 0) },
			job: { count: vi.fn(async () => 0) },
			recommendation: del(),
		};
		const prisma = {
			agentInstance: { findMany: vi.fn(async () => []) },
			investigation: fakeTx.investigation,
			job: fakeTx.job,
			$transaction: vi.fn(
				async (cb: (tx: typeof fakeTx) => Promise<unknown>) => cb(fakeTx),
			),
		} as unknown as PrismaService;
		const moduleRef = {
			get: vi.fn(() => ({ runsInFlight: () => 2 })),
		} as unknown as ModuleRef;
		const service = new SettingsService(prisma, moduleRef);
		const refusal =
			"2 run(s) are queued or running. Cancel them, or wait for them to finish, then reset.";

		await expect(service.resetData()).rejects.toThrow(refusal);
		await expect(service.factoryReset()).rejects.toThrow(refusal);
		await expect(service.activeRunCount()).resolves.toBe(2);
		expect(moduleRef.get).toHaveBeenCalledWith(RUNS_IN_FLIGHT, {
			strict: false,
		});
		expect(fakeTx.investigation.deleteMany).not.toHaveBeenCalled();
		expect(fakeTx.recommendation.deleteMany).not.toHaveBeenCalled();
	});
});

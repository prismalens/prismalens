// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	type TelemetryChoiceState,
	TelemetryService,
} from "../../host/telemetry/telemetry.service.js";
import { HealthController } from "./health.controller.js";

const telemetry = (state: TelemetryChoiceState = "on"): TelemetryService =>
	({
		choiceState: vi.fn(async () => state),
	}) as unknown as TelemetryService;

/**
 * #628: the payload used to claim "edition":"community" and
 * "services":{"queue":true} — neither is true of this single-process,
 * single-tenant build, and the queue flag was never checked against anything.
 * `version` used to be a hardcoded "0.1.0" regardless of what shipped.
 */
describe("HealthController", () => {
	it("never claims an edition or a queue service", async () => {
		const controller = new HealthController(
			undefined as never,
			telemetry(),
			undefined as never,
		);
		const body = await controller.health();

		expect(body).not.toHaveProperty("edition");
		expect(body.services).not.toHaveProperty("queue");
		expect(body.services).toEqual({ api: true });
	});

	it("reports a real, non-hardcoded version", async () => {
		const controller = new HealthController(
			undefined as never,
			telemetry(),
			undefined as never,
		);
		const body = await controller.health();

		expect(body.version).not.toBe("0.1.0");
		expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
	});

	describe("the usage-data choice state", () => {
		const healthWithChoice = (choice: "on" | "off" | null, env: NodeJS.ProcessEnv = {}) => {
			const prisma = {
				setting: {
					findUnique: vi.fn(async () => ({
						value: JSON.stringify({
							installId: "install-1",
							choice,
							chosenAt: choice === null ? null : "2026-10-06T10:00:00.000Z",
						}),
					})),
				},
			} as unknown as PrismaService;
			const service = new TelemetryService(prisma, vi.fn<typeof fetch>(), undefined, env);
			return { service, controller: new HealthController(undefined as never, service, undefined as never) };
		};

		it.each([
			{ choice: null, state: "unset" },
			{ choice: "on", state: "on" },
			{ choice: "off", state: "off" },
		] as const)("reports $state for choice $choice", async ({ choice, state }) => {
			const { controller } = healthWithChoice(choice);
			expect((await controller.health()).telemetry).toBe(state);
		});

		it("reports off when the environment overrides a saved on choice", async () => {
			const { controller, service } = healthWithChoice("on", { PRISMALENS_TELEMETRY: "off" });
			expect({
				health: (await controller.health()).telemetry,
				choice: (await service.getSettings()).choice,
			}).toEqual({ health: "off", choice: "on" });
		});

		it("carries no identifier", async () => {
			const controller = new HealthController(
				undefined as never,
				telemetry("unset"),
				undefined as never,
			);
			const body = JSON.stringify(await controller.health());
			expect(body).not.toMatch(/install/i);
			expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
		});

		it("still answers when the settings read fails", async () => {
			const broken = {
				choiceState: vi.fn(async () => {
					throw new Error("database is locked");
				}),
			} as unknown as TelemetryService;
			const body = await new HealthController(
				undefined as never,
				broken,
				undefined as never,
			).health();
			expect(body.status).toBe("ok");
			expect(body.telemetry).toBe("off");
		});
	});
});

it("readiness reports database availability", async () => {
 const query = vi.fn().mockResolvedValueOnce([{ n: 1 }]).mockRejectedValueOnce(new Error("locked"));
 const controller = new HealthController(undefined as never, telemetry(), { $queryRaw: query } as unknown as PrismaService);
 expect(await controller.ready()).toEqual({ ready: true });
 await expect(controller.ready()).rejects.toMatchObject({ status: 503, response: { ready: false } });
 expect(query).toHaveBeenCalledTimes(2);
});

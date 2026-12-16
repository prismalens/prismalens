// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { Alert } from "@prismalens/database";
import { AlertFactory } from "../../../test/factories/index.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { AlertsService } from "./alerts.service.js";
import type { UpdateAlertDto } from "./dto/index.js";

// Mock PrismaService to avoid Prisma import.meta issues
const mockPrismaService = {
	alert: {
		findUnique: vi.fn(),
		findMany: vi.fn(),
		update: vi.fn(),
		delete: vi.fn(),
		count: vi.fn(),
		groupBy: vi.fn(),
	},
};

describe("AlertsService (BDD)", () => {
	let service: AlertsService;

	beforeEach(async () => {
		vi.clearAllMocks();
		vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				AlertsService,
				{ provide: PrismaService, useValue: mockPrismaService },
			],
		}).compile();

		service = module.get<AlertsService>(AlertsService);
	});

	describe("findById", () => {
		it("should return alert when found", async () => {
			const alertId = "alert-123";
			const expectedAlert = AlertFactory.create({ id: alertId });
			mockPrismaService.alert.findUnique.mockResolvedValue(expectedAlert);

			const result = await service.findById(alertId);

			expect(result).toEqual(expectedAlert);
			expect(mockPrismaService.alert.findUnique).toHaveBeenCalledWith({
				where: { id: alertId },
				include: expect.any(Object),
			});
		});

		it("should return null when alert not found", async () => {
			mockPrismaService.alert.findUnique.mockResolvedValue(null);

			const result = await service.findById("non-existent");

			expect(result).toBeNull();
		});
	});

	describe("findAll", () => {
		it("should return all alerts with total count", async () => {
			const alerts = AlertFactory.createMany(3);
			mockPrismaService.alert.findMany.mockResolvedValue(alerts);
			mockPrismaService.alert.count.mockResolvedValue(3);

			const result = await service.findAll();

			expect(result).toEqual({ data: alerts, total: 3 });
			expect(mockPrismaService.alert.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {},
					orderBy: { triggeredAt: "desc" },
				}),
			);
			expect(mockPrismaService.alert.count).toHaveBeenCalledWith({ where: {} });
		});

		it("should filter by status and return count", async () => {
			const alerts = AlertFactory.createMany(2, { status: "acknowledged" });
			mockPrismaService.alert.findMany.mockResolvedValue(alerts);
			mockPrismaService.alert.count.mockResolvedValue(2);

			const result = await service.findAll({ status: "acknowledged" });

			expect(result.data).toEqual(alerts);
			expect(result.total).toBe(2);
			expect(mockPrismaService.alert.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { status: "acknowledged" },
				}),
			);
		});

		it("should apply pagination and reflect full total count even when data is truncated", async () => {
			const alerts = AlertFactory.createMany(2);
			mockPrismaService.alert.findMany.mockResolvedValue(alerts);
			mockPrismaService.alert.count.mockResolvedValue(5);

			const result = await service.findAll({ limit: 2, offset: 0 });

			expect(result.data.length).toBe(2);
			expect(result.total).toBe(5);
			expect(mockPrismaService.alert.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					take: 2,
					skip: 0,
				}),
			);
		});
	});

	describe("findAll with the unassigned filter", () => {
		// The row window has to apply to the unassigned set itself; filtering a
		// page of 100 in the browser instead hides every triggered alert behind
		// newer resolved ones.
		type StatusFilter = string | { in: readonly string[] } | undefined;
		type AlertWhere = {
			incidentId?: string | null;
			status?: StatusFilter;
			severity?: string;
		};

		const matches = (alert: Alert, where: AlertWhere): boolean => {
			if ("incidentId" in where && alert.incidentId !== where.incidentId) {
				return false;
			}
			if (where.severity !== undefined && alert.severity !== where.severity) {
				return false;
			}
			const status = where.status;
			if (typeof status === "string") return alert.status === status;
			if (status) return status.in.includes(alert.status);
			return true;
		};

		const seedPrisma = (rows: Alert[]) => {
			mockPrismaService.alert.findMany.mockImplementation(
				({
					where,
					take,
					skip,
				}: {
					where: AlertWhere;
					take?: number;
					skip?: number;
				}) => {
					const offset = skip ?? 0;
					const filtered = rows
						.filter((a) => matches(a, where))
						.sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime());
					return Promise.resolve(
						filtered.slice(
							offset,
							take === undefined ? undefined : offset + take,
						),
					);
				},
			);
			mockPrismaService.alert.count.mockImplementation(
				({ where }: { where: AlertWhere }) =>
					Promise.resolve(rows.filter((a) => matches(a, where)).length),
			);
		};

		const EPOCH = new Date("2026-08-20T00:00:00.000Z").getTime();
		const minutesAgo = (n: number) => new Date(EPOCH - n * 60_000);
		const INCIDENT_ID = "c0000000-0000-4000-8000-000000000001";

		const buildRows = (unassignedCount: number): Alert[] => [
			// Newest and incident-less, but not "unassigned" by the shared definition.
			...Array.from({ length: 120 }, (_, i) =>
				AlertFactory.create({
					status: i % 2 === 0 ? "resolved" : "suppressed",
					incidentId: null,
					triggeredAt: minutesAgo(i),
				}),
			),
			// Older, and the set both the Unmapped tab and the dashboard mean.
			...Array.from({ length: unassignedCount }, (_, i) =>
				AlertFactory.create({
					status: i % 2 === 0 ? "triggered" : "acknowledged",
					incidentId: null,
					triggeredAt: minutesAgo(200 + i),
				}),
			),
			...Array.from({ length: 10 }, (_, i) =>
				AlertFactory.create({
					status: "triggered",
					incidentId: INCIDENT_ID,
					triggeredAt: minutesAgo(300 + i),
				}),
			),
		];

		it("returns the triggered and acknowledged alerts even when 120 newer incident-less alerts are resolved or suppressed", async () => {
			seedPrisma(buildRows(30));

			const result = await service.findAll({ unassigned: true, limit: 100 });

			expect(result.total).toBe(30);
			expect(result.data).toHaveLength(30);
			expect(
				result.data.every(
					(a) =>
						a.incidentId === null &&
						(a.status === "triggered" || a.status === "acknowledged"),
				),
			).toBe(true);
		});

		it("reports the full unassigned count in total even when the page is capped at 100", async () => {
			seedPrisma(buildRows(130));

			const result = await service.findAll({ unassigned: true, limit: 100 });

			expect(result.data).toHaveLength(100);
			expect(result.total).toBe(130);
		});

		it("builds the where clause from incidentId null and the shared status set", async () => {
			seedPrisma(buildRows(30));

			await service.findAll({ unassigned: true, limit: 100 });

			expect(mockPrismaService.alert.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						incidentId: null,
						status: { in: ["triggered", "acknowledged"] },
					},
					take: 100,
				}),
			);
		});

		it("intersects with an explicit status instead of letting either filter win", async () => {
			seedPrisma(buildRows(30));

			const acknowledged = await service.findAll({
				unassigned: true,
				status: "acknowledged",
			});
			expect(acknowledged.total).toBe(15);
			expect(acknowledged.data.every((a) => a.status === "acknowledged")).toBe(
				true,
			);

			const resolved = await service.findAll({
				unassigned: true,
				status: "resolved",
			});
			expect(resolved.total).toBe(0);
			expect(resolved.data).toHaveLength(0);
		});

		it("still honours severity alongside the unassigned filter", async () => {
			seedPrisma([
				AlertFactory.create({
					status: "triggered",
					incidentId: null,
					severity: "critical",
					triggeredAt: minutesAgo(1),
				}),
				AlertFactory.create({
					status: "triggered",
					incidentId: null,
					severity: "low",
					triggeredAt: minutesAgo(2),
				}),
			]);

			const result = await service.findAll({
				unassigned: true,
				severity: "critical",
			});

			expect(result.total).toBe(1);
			expect(result.data[0]?.severity).toBe("critical");
		});
	});

	describe("update", () => {
		it("should update and return alert", async () => {
			const alertId = "alert-123";
			const updateDto: UpdateAlertDto = { title: "Updated" };
			const updatedAlert = AlertFactory.create({
				id: alertId,
				title: "Updated",
			});
			mockPrismaService.alert.update.mockResolvedValue(updatedAlert);

			const result = await service.update(alertId, updateDto);

			expect(result).toEqual(updatedAlert);
			expect(mockPrismaService.alert.update).toHaveBeenCalledWith({
				where: { id: alertId },
				data: expect.objectContaining({ title: "Updated" }),
			});
		});

		it("should return null when update fails", async () => {
			mockPrismaService.alert.update.mockRejectedValue(new Error("Not found"));

			const result = await service.update("non-existent", { title: "Title" });

			expect(result).toBeNull();
		});
	});

	describe("updateStatus", () => {
		it("should update status", async () => {
			const alertId = "alert-123";
			const updatedAlert = AlertFactory.create({
				id: alertId,
				status: "resolved",
			});
			mockPrismaService.alert.update.mockResolvedValue(updatedAlert);

			const result = await service.updateStatus(alertId, "resolved");

			expect(result).toEqual(updatedAlert);
			expect(mockPrismaService.alert.update).toHaveBeenCalledWith({
				where: { id: alertId },
				data: expect.objectContaining({ status: "resolved" }),
			});
		});
	});

	describe("delete", () => {
		it("should delete alert and return true", async () => {
			mockPrismaService.alert.delete.mockResolvedValue(AlertFactory.create());

			const result = await service.delete("alert-123");

			expect(result).toBe(true);
			expect(mockPrismaService.alert.delete).toHaveBeenCalledWith({
				where: { id: "alert-123" },
			});
		});

		it("should return false when delete fails", async () => {
			mockPrismaService.alert.delete.mockRejectedValue(new Error("Not found"));

			const result = await service.delete("non-existent");

			expect(result).toBe(false);
		});
	});

	describe("count", () => {
		it("should return total count", async () => {
			mockPrismaService.alert.count.mockResolvedValue(42);

			const result = await service.count();

			expect(result).toBe(42);
			expect(mockPrismaService.alert.count).toHaveBeenCalledWith({
				where: {},
			});
		});

		it("should count with filters", async () => {
			mockPrismaService.alert.count.mockResolvedValue(15);

			await service.count({ status: "triggered" });

			expect(mockPrismaService.alert.count).toHaveBeenCalledWith({
				where: { status: "triggered" },
			});
		});
	});

});

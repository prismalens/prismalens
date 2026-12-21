// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { ContextPackService } from "./context-pack.service.js";

function makeMockPrisma() {
	return {
		incident: {
			findUnique: vi.fn().mockResolvedValue({
				id: "inc-1",
				serviceId: "svc-pay",
				alerts: [
					{
						serviceId: "svc-pay",
						title: "500s spiked",
						triggeredAt: new Date("2026-09-19T12:00:00Z"),
					},
				],
			}),
		},
		serviceDependency: {
			findMany: vi.fn(edgeQuery([
				{
					dependentId: "svc-checkout",
					dependencyId: "svc-pay",
					criticality: "required",
					dependent: { id: "svc-checkout", name: "checkout" },
				},
			])),
		},
	};
}

type Edge = {
	dependentId: string;
	dependencyId: string;
	criticality: string | null;
	dependent?: { id: string; name: string };
	dependency?: { id: string; name: string };
};

/** A serviceDependency.findMany over `edges` that honours one direction and `take`. */
function edgeQuery(edges: Edge[]) {
	return async (args?: {
		where?: {
			dependencyId?: { in: string[] };
			dependentId?: { in: string[] };
		};
		take?: number;
	}) => {
		const w = args?.where;
		const rows = edges.filter(
			(e) =>
				(!w?.dependencyId || w.dependencyId.in.includes(e.dependencyId)) &&
				(!w?.dependentId || w.dependentId.in.includes(e.dependentId)),
		);
		return typeof args?.take === "number" ? rows.slice(0, args.take) : rows;
	};
}

async function buildService(mockPrisma: ReturnType<typeof makeMockPrisma>) {
	const module: TestingModule = await Test.createTestingModule({
		providers: [ContextPackService, { provide: PrismaService, useValue: mockPrisma }],
	}).compile();
	return module.get<ContextPackService>(ContextPackService);
}

describe("ContextPackService", () => {
	let mockPrisma: ReturnType<typeof makeMockPrisma>;
	let service: ContextPackService;

	beforeEach(async () => {
		vi.clearAllMocks();
		vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		mockPrisma = makeMockPrisma();
		service = await buildService(mockPrisma);
	});

	it("returns null when the incident does not exist", async () => {
		mockPrisma.incident.findUnique.mockResolvedValueOnce(null);
		expect(await service.assemble("missing")).toBeNull();
	});

	it("scopes the window to the alert times", async () => {
		const pack = await service.assemble("inc-1");
		expect(pack?.window.start).toBe("2026-09-18T12:00:00.000Z");
	});

	it("ranks the one-hop dependent neighbourhood", async () => {
		const pack = await service.assemble("inc-1");
		expect(pack?.neighbors).toEqual([
			{ name: "checkout", relation: "dependent", criticality: "required" },
		]);
	});

	it("returns dependent neighbours first then dependencies, one query per direction", async () => {
		mockPrisma.serviceDependency.findMany.mockImplementation(
			edgeQuery([
				{
					dependentId: "svc-pay",
					dependencyId: "svc-pg",
					criticality: "optional",
					dependency: { id: "svc-pg", name: "postgres" },
				},
				{
					dependentId: "svc-checkout",
					dependencyId: "svc-pay",
					criticality: null,
					dependent: { id: "svc-checkout", name: "checkout" },
				},
			]),
		);

		const pack = await service.assemble("inc-1");

		expect(pack?.neighbors).toEqual([
			{ name: "checkout", relation: "dependent", criticality: null },
			{ name: "postgres", relation: "dependency", criticality: "optional" },
		]);
		expect(mockPrisma.serviceDependency.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { dependencyId: { in: ["svc-pay"] } },
				take: 20,
			}),
		);
		expect(mockPrisma.serviceDependency.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { dependentId: { in: ["svc-pay"] } },
				take: 19,
			}),
		);
	});

	it("keeps 20 dependents when dependency edges come first in the table (#805)", async () => {
		const dependencies = Array.from({ length: 40 }, (_, i) => ({
			dependentId: "svc-pay",
			dependencyId: `svc-dep-${i}`,
			criticality: "optional",
			dependency: { id: `svc-dep-${i}`, name: `dep-${i}` },
		}));
		const dependents = Array.from({ length: 25 }, (_, i) => ({
			dependentId: `svc-caller-${i}`,
			dependencyId: "svc-pay",
			criticality: "required",
			dependent: { id: `svc-caller-${i}`, name: `caller-${i}` },
		}));
		mockPrisma.serviceDependency.findMany.mockImplementation(
			edgeQuery([...dependencies, ...dependents]),
		);

		const pack = await service.assemble("inc-1");

		expect(pack?.neighbors).toHaveLength(20);
		expect(pack?.neighbors.every((n) => n.relation === "dependent")).toBe(true);
	});

	it("fills the slots dependents leave with dependencies", async () => {
		const dependencies = Array.from({ length: 30 }, (_, i) => ({
			dependentId: "svc-pay",
			dependencyId: `svc-dep-${i}`,
			criticality: "optional",
			dependency: { id: `svc-dep-${i}`, name: `dep-${i}` },
		}));
		const dependents = Array.from({ length: 5 }, (_, i) => ({
			dependentId: `svc-caller-${i}`,
			dependencyId: "svc-pay",
			criticality: "required",
			dependent: { id: `svc-caller-${i}`, name: `caller-${i}` },
		}));
		mockPrisma.serviceDependency.findMany.mockImplementation(
			edgeQuery([...dependencies, ...dependents]),
		);

		const pack = await service.assemble("inc-1");

		expect(pack?.neighbors.map((n) => n.relation)).toEqual([
			...Array(5).fill("dependent"),
			...Array(15).fill("dependency"),
		]);
	});

	it("records an unavailable family when its query throws, and still returns the pack", async () => {
		mockPrisma.serviceDependency.findMany.mockRejectedValueOnce(new Error("db timeout"));

		const pack = await service.assemble("inc-1");

		expect(pack?.unavailable).toEqual([{ family: "neighbors", reason: "db timeout" }]);
		expect(pack?.neighbors).toEqual([]);
		expect(pack?.window.start).toBe("2026-09-18T12:00:00.000Z");
	});
});

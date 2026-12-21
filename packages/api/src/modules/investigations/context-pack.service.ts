// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Logger } from "@nestjs/common";
import {
	type ContextPack,
	type NeighborService,
	type UnavailableFamily,
} from "@prismalens/contracts/schemas";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { computeWindow } from "../overlay/overlay.logic.js";

function errorMessage(e: unknown): string {
	const msg = e instanceof Error ? e.message : String(e);
	return msg.slice(0, 200);
}

/** A failed family leaves the other facts available to the agent. */
@Injectable()
export class ContextPackService {
	private readonly logger = new Logger(ContextPackService.name);

	constructor(private readonly prisma: PrismaService) {}

	async assemble(incidentId: string): Promise<ContextPack | null> {
		const incident = await this.prisma.incident.findUnique({
			where: { id: incidentId },
			select: {
				serviceId: true,
				alerts: {
					select: {
						serviceId: true,
						triggeredAt: true,
					},
				},
			},
		});
		if (!incident) return null;

		const affectedServiceIds = new Set<string>();
		if (incident.serviceId) affectedServiceIds.add(incident.serviceId);
		for (const a of incident.alerts)
			if (a.serviceId) affectedServiceIds.add(a.serviceId);
		const affected = [...affectedServiceIds];

		const window = computeWindow(
			incident.alerts.map((a) => a.triggeredAt),
			clock.date(),
		);
		return this.serviceFacts(affected, window);
	}

	assembleForService(serviceId: string): Promise<ContextPack> {
		return this.serviceFacts([serviceId], computeWindow([], clock.date()));
	}

	private async serviceFacts(
		affected: string[],
		window: ReturnType<typeof computeWindow>,
	): Promise<ContextPack> {
		const unavailable: UnavailableFamily[] = [];

		let neighbors: NeighborService[] = [];
		try {
			neighbors = await this.loadNeighbors(affected);
		} catch (e) {
			this.logger.warn(
				`Context pack: neighbors family failed — ${errorMessage(e)}`,
			);
			unavailable.push({ family: "neighbors", reason: errorMessage(e) });
		}

		return {
			window: {
				start: window.start.toISOString(),
				end: window.end.toISOString(),
			},
			neighbors,
			unavailable,
			assembledAt: clock.date().toISOString(),
		};
	}

	private async loadNeighbors(affected: string[]): Promise<NeighborService[]> {
		if (affected.length === 0) return [];
		const limit = 20;
		const criticality = (e: { criticality: string }) =>
			(e.criticality as NeighborService["criticality"]) ?? null;
		// Dependents lead, so they are fetched first and dependencies fill what is left (#805).
		const dependentEdges = await this.prisma.serviceDependency.findMany({
			where: { dependencyId: { in: affected } },
			include: { dependent: { select: { name: true } } },
			take: limit,
		});
		const dependents: NeighborService[] = dependentEdges.map((e) => ({
			name: e.dependent.name,
			relation: "dependent" as const,
			criticality: criticality(e),
		}));
		const room = limit - dependents.length;
		if (room <= 0) return dependents;
		const dependencyEdges = await this.prisma.serviceDependency.findMany({
			where: { dependentId: { in: affected } },
			include: { dependency: { select: { name: true } } },
			take: room,
		});
		const dependencies: NeighborService[] = dependencyEdges.map((e) => ({
			name: e.dependency.name,
			relation: "dependency" as const,
			criticality: criticality(e),
		}));
		return [...dependents, ...dependencies];
	}
}

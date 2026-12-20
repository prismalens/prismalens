// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Logger } from "@nestjs/common";
import {
	type ChangeFact,
	type ContextPack,
	type NeighborService,
	type UnavailableFamily,
} from "@prismalens/contracts/schemas";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { computeWindow } from "../overlay/overlay.logic.js";

/** Coerce a metadata value to a trimmed identifier string, or null. */
function asIdentifier(value: unknown): string | null {
	if (typeof value === "string") return value.trim() || null;
	if (typeof value === "number") return String(value);
	return null;
}

const KNOWN_CHANGE_KINDS = new Set<ChangeFact["kind"]>([
	"deployment",
	"config",
	"migration",
	"rollback",
]);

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

		let changes: ChangeFact[] = [];
		try {
			changes = await this.loadChanges(affected, window);
		} catch (e) {
			this.logger.warn(
				`Context pack: changes family failed — ${errorMessage(e)}`,
			);
			unavailable.push({ family: "changes", reason: errorMessage(e) });
		}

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
			changes,
			neighbors,
			unavailable,
			assembledAt: clock.date().toISOString(),
		};
	}

	private async loadChanges(
		affected: string[],
		window: { start: Date; end: Date },
	): Promise<ChangeFact[]> {
		if (affected.length === 0) return [];
		const rows = await this.prisma.changeEvent.findMany({
			where: {
				serviceId: { in: affected },
				type: { in: [...KNOWN_CHANGE_KINDS] },
				timestamp: { gte: window.start, lte: window.end },
			},
			orderBy: { timestamp: "desc" },
			take: 20,
		});
		if (rows.length === 0) return [];

		const serviceIds = [
			...new Set(
				rows.map((r) => r.serviceId).filter((id): id is string => Boolean(id)),
			),
		];
		const services = serviceIds.length
			? await this.prisma.service.findMany({
					where: { id: { in: serviceIds } },
					select: { id: true, name: true },
				})
			: [];
		const nameById = new Map(services.map((s) => [s.id, s.name]));

		const facts: ChangeFact[] = [];
		for (const r of rows) {
			const meta = safeParseJsonObject(r.metadata) ?? {};
			const ref =
				asIdentifier(meta.version) ??
				asIdentifier(meta.sha) ??
				asIdentifier(meta.commit);
			facts.push({
				kind: r.type as ChangeFact["kind"],
				service: r.serviceId ? (nameById.get(r.serviceId) ?? null) : null,
				at: r.timestamp.toISOString(),
				source: r.source,
				ref,
				summary: (r.description ?? r.type).slice(0, 300),
			});
		}
		return facts;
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

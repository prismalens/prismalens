// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { UNASSIGNED_ALERT_STATUSES } from "@prismalens/contracts/schemas";
import type { Alert } from "@prismalens/database";
import { PrismaService } from "../../core/prisma/prisma.service.js";

export type { Alert };

export type AlertWithRelations = Alert & {
	incident?: {
		id: string;
		number: number;
		title: string;
		status: string;
	} | null;
	service?: {
		id: string;
		name: string;
		displayName: string | null;
	} | null;
	events?: Array<{
		id: string;
		source: string;
		eventType: string;
		receivedAt: Date;
	}>;
};

@Injectable()
export class AlertsService {
	constructor(private readonly prisma: PrismaService) {}

	/**
	 * Find all alerts with filters
	 */
	async findAll(options?: {
		status?: string;
		severity?: string;
		serviceId?: string;
		incidentId?: string;
		hasIncident?: boolean;
		unassigned?: boolean;
		limit?: number;
		offset?: number;
	}): Promise<{ data: AlertWithRelations[]; total: number }> {
		// `unassigned` is the sole definition of the dashboard's "Unassigned" set,
		// intersected with an explicit `status` so neither filter silently wins.
		const unassignedStatuses = options?.unassigned
			? UNASSIGNED_ALERT_STATUSES.filter(
					(s) => options.status === undefined || s === options.status,
				)
			: undefined;

		const where = {
			...(unassignedStatuses
				? { status: { in: unassignedStatuses } }
				: options?.status && { status: options.status }),
			...(options?.severity && { severity: options.severity }),
			...(options?.serviceId && { serviceId: options.serviceId }),
			// All three write `incidentId`, so precedence is explicit: `unassigned`
			// (a row with an incident is never unassigned) outranks a specific
			// incidentId, which outranks the coarser hasIncident.
			...(options?.unassigned
				? { incidentId: null }
				: options?.incidentId
					? { incidentId: options.incidentId }
					: options?.hasIncident !== undefined && {
							incidentId: options.hasIncident ? { not: null } : null,
						}),
		};

		const [data, total] = await Promise.all([
			this.prisma.alert.findMany({
				where,
				include: {
					incident: {
						select: {
							id: true,
							number: true,
							title: true,
							status: true,
							severity: true,
						},
					},
					service: true,
				},
				orderBy: { triggeredAt: "desc" },
				take: options?.limit,
				skip: options?.offset,
			}),
			this.prisma.alert.count({ where }),
		]);

		return { data, total };
	}

	/**
	 * Get alert statistics
	 */
	async getStats(): Promise<{
		total: number;
		byStatus: Record<string, number>;
		bySeverity: Record<string, number>;
		uncorrelated: number;
	}> {
		const [total, byStatus, bySeverity, uncorrelated] = await Promise.all([
			this.prisma.alert.count(),
			this.prisma.alert.groupBy({
				by: ["status"],
				_count: true,
			}),
			this.prisma.alert.groupBy({
				by: ["severity"],
				_count: true,
			}),
			this.prisma.alert.count({
				where: { incidentId: null },
			}),
		]);

		return {
			total,
			byStatus: byStatus.reduce(
				(acc, item) => {
					acc[item.status] = item._count;
					return acc;
				},
				{} as Record<string, number>,
			),
			bySeverity: bySeverity.reduce(
				(acc, item) => {
					acc[item.severity] = item._count;
					return acc;
				},
				{} as Record<string, number>,
			),
			uncorrelated,
		};
	}
}

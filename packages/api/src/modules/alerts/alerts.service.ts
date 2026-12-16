// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Logger } from "@nestjs/common";
import { UNASSIGNED_ALERT_STATUSES } from "@prismalens/contracts/schemas";
import type { Alert } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { UpdateAlertDto } from "./dto/index.js";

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
	private readonly logger = new Logger(AlertsService.name);

	constructor(private readonly prisma: PrismaService) {}

	/**
	 * Find alert by ID with relations
	 */
	async findById(id: string): Promise<AlertWithRelations | null> {
		return this.prisma.alert.findUnique({
			where: { id },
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
				events: {
					select: {
						id: true,
						source: true,
						eventType: true,
						receivedAt: true,
					},
					orderBy: { receivedAt: "desc" },
					take: 10,
				},
			},
		});
	}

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
	 * Find uncorrelated alerts (not linked to any incident)
	 */
	async findUncorrelated(limit: number = 100): Promise<Alert[]> {
		return this.prisma.alert.findMany({
			where: {
				incidentId: null,
				status: "triggered",
			},
			orderBy: { triggeredAt: "asc" },
			take: limit,
		});
	}

	/**
	 * Update an alert
	 */
	async update(id: string, dto: UpdateAlertDto): Promise<Alert | null> {
		try {
			const updateData: Record<string, unknown> = {
				...dto,
				updatedAt: clock.date(),
			};

			if (dto.tags) {
				updateData.tags = JSON.stringify(dto.tags);
			}

			const alert = await this.prisma.alert.update({
				where: { id },
				data: updateData,
			});

			this.logger.log(`Updated alert ${id}`);
			return alert;
		} catch {
			return null;
		}
	}

	/**
	 * Update alert status
	 */
	async updateStatus(id: string, status: string): Promise<Alert | null> {
		const updateData: Record<string, unknown> = {
			status,
			updatedAt: clock.date(),
		};

		if (status === "acknowledged") {
			updateData.acknowledgedAt = clock.date();
		}
		if (status === "resolved") {
			updateData.resolvedAt = clock.date();
		}

		try {
			return await this.prisma.alert.update({
				where: { id },
				data: updateData,
			});
		} catch {
			return null;
		}
	}

	/**
	 * Acknowledge an alert
	 */
	async acknowledge(id: string): Promise<Alert | null> {
		return this.updateStatus(id, "acknowledged");
	}

	/**
	 * Resolve an alert
	 */
	async resolve(id: string): Promise<Alert | null> {
		return this.updateStatus(id, "resolved");
	}

	/**
	 * Delete an alert
	 */
	async delete(id: string): Promise<boolean> {
		try {
			await this.prisma.alert.delete({
				where: { id },
			});
			this.logger.log(`Deleted alert ${id}`);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Count alerts
	 */
	async count(options?: {
		status?: string;
		severity?: string;
		hasIncident?: boolean;
	}): Promise<number> {
		return this.prisma.alert.count({
			where: {
				...(options?.status && { status: options.status }),
				...(options?.severity && { severity: options.severity }),
				...(options?.hasIncident !== undefined && {
					incidentId: options.hasIncident ? { not: null } : null,
				}),
			},
		});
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

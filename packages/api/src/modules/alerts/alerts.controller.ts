// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import {
	type Alert,
	type AlertWithRelations,
	alertsContract,
} from "@prismalens/contracts";
import type { Alert as PrismaAlert } from "@prismalens/database";
import { AlertsService } from "./alerts.service.js";

@Controller()
export class AlertsController {
	constructor(private readonly alertsService: AlertsService) {}

	/**
	 * Implement the entire alerts contract
	 * All endpoints are type-safe with input validation via Zod
	 */
	@Implement(alertsContract)
	alerts() {
		return {
			// GET /alerts - List alerts with filtering
			list: implement(alertsContract.list).handler(async ({ input }) => {
				const { data, total } = await this.alertsService.findAll({
					status: input.status,
					severity: input.severity,
					serviceId: input.serviceId,
					incidentId: input.incidentId,
					hasIncident: input.hasIncident,
					unassigned: input.unassigned,
					limit: input.limit,
					offset: input.offset,
				});
				const limit = input.limit;
				const offset = input.offset;
				return {
					data: data.map((a) => this.serializeAlertWithRelations(a)),
					pagination: {
						total,
						limit,
						offset,
						hasMore: offset + data.length < total,
					},
				};
			}),

			// GET /alerts/stats - Get alert statistics
			getStats: implement(alertsContract.getStats).handler(async () => {
				return this.alertsService.getStats();
			}),
		};
	}

	private serializeAlert(alert: PrismaAlert): Alert {
		// Explicit whitelist — never spread the raw Prisma row. The `tenantId` column
		// (dormant multi-tenancy hedge) and any future internal columns
		// must stay out of the API response (follow-up 4b, issue #302).
		return {
			id: alert.id,
			dedupKey: alert.dedupKey,
			fingerprint: alert.fingerprint ?? null,
			externalId: alert.externalId ?? null,
			title: alert.title,
			description: alert.description ?? null,
			severity: alert.severity,
			status: alert.status,
			source: alert.source ?? null,
			sourceUrl: alert.sourceUrl ?? null,
			serviceId: alert.serviceId ?? null,
			incidentId: alert.incidentId ?? null,
			rawPayload: alert.rawPayload ?? null,
			tags: alert.tags ? JSON.parse(alert.tags) : null,
			labels: alert.labels ? JSON.parse(alert.labels) : null,
			occurrenceCount: alert.occurrenceCount,
			triggeredAt: alert.triggeredAt?.toISOString(),
			acknowledgedAt: alert.acknowledgedAt?.toISOString() ?? null,
			resolvedAt: alert.resolvedAt?.toISOString() ?? null,
			lastOccurrence: alert.lastOccurrence?.toISOString(),
			createdAt: alert.createdAt?.toISOString(),
			updatedAt: alert.updatedAt?.toISOString(),
		} as Alert;
	}

	/**
	 * Serialize alert with relations for API response
	 */
	private serializeAlertWithRelations(
		alert: Record<string, any>,
	): AlertWithRelations {
		const serialized = this.serializeAlert(alert as PrismaAlert) as any;

		if (alert.service) {
			serialized.service = {
				...alert.service,
				displayName: alert.service.displayName ?? null,
				description: alert.service.description ?? null,
				team: alert.service.team ?? null,
				slackChannel: alert.service.slackChannel ?? null,
				tags: alert.service.tags ? JSON.parse(alert.service.tags) : null,
				metadata: alert.service.metadata
					? JSON.parse(alert.service.metadata)
					: null,
				createdAt: alert.service.createdAt?.toISOString(),
				updatedAt: alert.service.updatedAt?.toISOString(),
			};
		}

		if (alert.incident) {
			serialized.incident = {
				id: alert.incident.id,
				number: alert.incident.number,
				title: alert.incident.title,
				status: alert.incident.status,
				severity: alert.incident.severity,
			};
		}

		return serialized as AlertWithRelations;
	}
}

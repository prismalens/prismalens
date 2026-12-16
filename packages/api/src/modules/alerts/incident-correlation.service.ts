// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Logger } from "@nestjs/common";
import {
	ENDED_INCIDENT_STATUSES,
	OPEN_INCIDENT_STATUSES,
} from "@prismalens/contracts";
import type { Alert } from "@prismalens/database";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { IncidentsService } from "../incidents/incidents.service.js";

export interface IncidentCorrelationResult {
	incidentId: string;
	incidentNumber: number;
	isNewIncident: boolean;
	reason: string;
}

/**
 * What the deferred correlation module (rule editor, suppression) was
 * replaced with (prismalens/prismalens#608, C5 on #337): one firing alert
 * becomes one incident, deduplicated by `Alert.fingerprint` against an
 * incident that is still open. No rule table, no suppression, no
 * configurability.
 */
@Injectable()
export class IncidentCorrelationService {
	private readonly logger = new Logger(IncidentCorrelationService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly incidentsService: IncidentsService,
	) {}

	async correlateAlert(alert: Alert): Promise<IncidentCorrelationResult> {
		if (alert.incidentId) {
			const existing = await this.prisma.incident.findUnique({
				where: { id: alert.incidentId },
			});
			if (existing) {
				return {
					incidentId: existing.id,
					incidentNumber: existing.number,
					isNewIncident: false,
					reason: "Already correlated to incident",
				};
			}
		}

		if (alert.fingerprint) {
			// The fingerprint carries the alert's `service` label, so two services
			// in one grouped delivery never share one (#633 edge 12). The service
			// scope below still narrows, never widens: an alert with no registered
			// service matches only an incident with none. A merged incident carries
			// several services, so its alerts' count too (#673 w37).
			const openMatch = await this.prisma.alert.findFirst({
				where: {
					fingerprint: alert.fingerprint,
					id: { not: alert.id },
					incidentId: { not: null },
					incident: {
						status: { in: [...OPEN_INCIDENT_STATUSES] },
						...serviceScope(alert.serviceId),
					},
				},
				include: { incident: true },
				orderBy: { triggeredAt: "desc" },
			});

			if (openMatch?.incident) {
				await this.incidentsService.addAlert(openMatch.incident.id, alert.id);
				this.logger.log(
					`Alert ${alert.id} matched the label set of open incident ${openMatch.incident.id}`,
				);
				return {
					incidentId: openMatch.incident.id,
					incidentNumber: openMatch.incident.number,
					isNewIncident: false,
					reason: alert.serviceId
						? "Matched by alert fingerprint on the same service"
						: "Matched by alert fingerprint",
				};
			}
		}

		// The same alert's last incident, when it ended: the new one names it
		// so a refire after Close reads as a second outage, not a swallowed one (walk f32).
		// dedupKey first: the fingerprint hashes the description, which can change
		// (#673 w43), and a shared fingerprint must not pick another alert's incident.
		const identity = [
			...(alert.dedupKey ? [{ dedupKey: alert.dedupKey }] : []),
			...(alert.fingerprint ? [{ fingerprint: alert.fingerprint }] : []),
		];
		const endedMatch = (match: (typeof identity)[number]) =>
			this.prisma.alert.findFirst({
				where: {
					...match,
					id: { not: alert.id },
					incidentId: { not: null },
					incident: {
						status: { in: [...ENDED_INCIDENT_STATUSES] },
						...serviceScope(alert.serviceId),
					},
				},
				include: { incident: true },
				orderBy: { triggeredAt: "desc" },
			});
		let prior: Awaited<ReturnType<typeof endedMatch>> = null;
		for (const match of identity) {
			prior = await endedMatch(match);
			if (prior) break;
		}
		const incident = await this.incidentsService.create({
			title: alert.title,
			description: alert.description ?? undefined,
			severity: alert.severity as
				| "critical"
				| "high"
				| "medium"
				| "low"
				| "info",
			serviceId: alert.serviceId ?? undefined,
			correlationReason: "New alert - no matching open incident",
			...(prior?.incident
				? {
						priorIncident: {
							id: prior.incident.id,
							number: prior.incident.number,
							status: prior.incident.status,
							endedAt: prior.incident.resolvedAt,
							alertName: alertName(alert),
						},
					}
				: {}),
		});
		await this.incidentsService.addAlert(incident.id, alert.id);

		return {
			incidentId: incident.id,
			incidentNumber: incident.number,
			isNewIncident: true,
			reason: "Created new incident",
		};
	}
}

/** An incident on this service: its own, or one of its alerts' after a merge. */
function serviceScope(serviceId: string | null) {
	// A serviceless alert matches only an incident with no service of its own.
	if (serviceId === null) return { serviceId: null };
	return { OR: [{ serviceId }, { alerts: { some: { serviceId } } }] };
}

/** The rule's name from the label set, else the alert's title. */
function alertName(alert: Alert): string {
	try {
		const labels: unknown = alert.labels ? JSON.parse(alert.labels) : null;
		if (labels && typeof labels === "object") {
			const name = (labels as Record<string, unknown>).alertname;
			if (typeof name === "string" && name) return name;
		}
	} catch {
		// an unreadable label set falls back to the title
	}
	return alert.title;
}

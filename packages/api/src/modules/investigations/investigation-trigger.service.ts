// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Investigation Trigger Service
 *
 * Handles automatic investigation triggers based on:
 * - Severity (critical alerts)
 * - Service tier (P1 services)
 * - Alert threshold (X alerts within Y minutes)
 * - Scheduled checks (incidents open > Z hours)
 * - Re-trigger on new alerts
 *
 * Based on BigPanda pattern: proactive investigation for critical incidents
 */

import {
	type BeforeApplicationShutdown,
	forwardRef,
	Inject,
	Injectable,
	Logger,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
	DEFAULT_TRIGGER_POLICY,
	LIVE_WORKFLOW_STATUSES,
	type TriggerPolicy,
	TriggerPolicySchema,
	toFiringAlert,
} from "@prismalens/contracts";
import type {
	Alert,
	Incident,
	Investigation,
	Service,
} from "@prismalens/database";
import * as clock from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { InFlight } from "../../core/lifecycle/in-flight.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { ResetInProgressError } from "../../core/settings/settings.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { TimelineEntryType, TimelineSource } from "../../shared/enums/index.js";
import {
	ALERT_CORRELATED_EVENT,
	type AlertCorrelatedEvent,
} from "../../shared/events/investigation-events.js";
import { IntegrationsService } from "../integrations/integrations.service.js";
import { TimelineService } from "../timeline/timeline.service.js";
import { InvestigationsService } from "./investigations.service.js";

/**
 * Trigger decision result
 */
export interface TriggerDecision {
	shouldTrigger: boolean;
	triggerType:
		| "manual"
		| "auto_critical"
		| "auto_tier"
		| "alert_threshold"
		| "scheduled"
		| "re_trigger"
		| null;
	reason: string | null;
}

/** At most one automatic reopen run per incident in this span: a flapping alert must not queue run after run (#673 w25 review M8). */
export const REOPEN_RUN_SPACING_MS = 60 * 60 * 1000;

export const NO_SERVICE_REASON =
	"This alert did not say which project it is about, so there is no code to look at. Add the label `service=<project name>` (or the field `serviceName`) to the alert, or open the incident, pick its service and press Investigate.";

const plainFolderReason = (name: string) =>
	`${name} is a folder with no git, so there is no code history to investigate. Start git in it from its project page, then send the alert again.`;

/** The service's own policy from `metadata.investigation.trigger`; the default when absent or invalid. */
export function readTriggerPolicy(metadata: string | null): TriggerPolicy {
	if (!metadata) return DEFAULT_TRIGGER_POLICY;
	try {
		const parsed = JSON.parse(metadata) as {
			investigation?: { trigger?: unknown };
		};
		const result = TriggerPolicySchema.safeParse(
			parsed?.investigation?.trigger,
		);
		return result.success ? result.data : DEFAULT_TRIGGER_POLICY;
	} catch {
		return DEFAULT_TRIGGER_POLICY;
	}
}

const SEVERITIES_FOR_POLICY: Record<
	Exclude<TriggerPolicy, "always" | "never">,
	readonly string[]
> = {
	critical_and_high: ["critical", "high"],
	critical_only: ["critical"],
};

@Injectable()
export class InvestigationTriggerService implements BeforeApplicationShutdown {
	private readonly listening = new InFlight();

	private readonly logger = new Logger(InvestigationTriggerService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly dispatchService: DispatchService,
		private readonly integrationsService: IntegrationsService,
		@Inject(forwardRef(() => TimelineService))
		private readonly timelineService: TimelineService,
		private readonly investigationsService: InvestigationsService,
		private readonly harnessService: HarnessService,
	) {}

	/**
	 * Whether an alert landing on this incident starts an investigation, by the
	 * service's own policy. No service means no repository, so never.
	 */
	async shouldTriggerInvestigation(
		incident: Incident & { service?: Service | null },
	): Promise<TriggerDecision> {
		if (!incident.service) {
			return {
				shouldTrigger: false,
				triggerType: null,
				reason: NO_SERVICE_REASON,
			};
		}
		const policy = readTriggerPolicy(incident.service.metadata);
		if (policy === "never") {
			return {
				shouldTrigger: false,
				triggerType: null,
				reason: `Auto-investigation is off for ${incident.service.name}. Change it on the ${incident.service.name} service's Investigation tab (open the service from this incident), or press Investigate on this incident.`,
			};
		}

		const existingInvestigation = await this.prisma.investigation.findFirst({
			where: {
				incidentId: incident.id,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
		});
		if (existingInvestigation) {
			return {
				shouldTrigger: false,
				triggerType: null,
				reason: "Investigation already in progress",
			};
		}

		if (policy === "always") {
			return {
				shouldTrigger: true,
				triggerType: "auto_tier",
				reason: "Auto-investigation policy: always",
			};
		}
		if (SEVERITIES_FOR_POLICY[policy].includes(incident.severity)) {
			return {
				shouldTrigger: true,
				triggerType: "auto_critical",
				reason: `Auto-investigation policy: ${policy}, incident severity ${incident.severity}`,
			};
		}
		return {
			shouldTrigger: false,
			triggerType: null,
			reason: `Incident severity ${incident.severity} is below the policy of ${incident.service.name} (${policy.replace(/_/g, " ")}). Change it on the ${incident.service.name} service's Investigation tab (open the service from this incident), or press Investigate on this incident.`,
		};
	}

	@OnEvent(ALERT_CORRELATED_EVENT)
	handleAlertCorrelated(event: AlertCorrelatedEvent): Promise<void> {
		return this.listening.track(this.correlated(event));
	}

	beforeApplicationShutdown(): Promise<void> {
		return this.listening.settled();
	}

	private async correlated(event: AlertCorrelatedEvent): Promise<void> {
		const [alert, incident] = await Promise.all([
			this.prisma.alert.findUnique({ where: { id: event.alertId } }),
			this.prisma.incident.findUnique({
				where: { id: event.incidentId },
				include: { service: true },
			}),
		]);
		if (!alert || !incident) {
			this.logger.warn(
				`alert.correlated: alert ${event.alertId} or incident ${event.incidentId} not found`,
			);
			return;
		}
		await this.onAlertCorrelated(
			alert,
			incident,
			event.isNewIncident,
			event.reopened === true,
		);
	}

	/**
	 * The auto-investigation decision for an alert that just landed on an
	 * incident. The alert that opened the incident decides, and so does a refire
	 * that reopened it (`re_trigger`, #673 w25); a later alert correlated into an
	 * open incident never starts a second run (re-running on new evidence is the
	 * 0.6 storm work). When the decision is no, the timeline says why.
	 */
	async onAlertCorrelated(
		alert: Alert,
		incident: Incident & { service?: Service | null },
		isNewIncident: boolean,
		reopened = false,
	): Promise<void> {
		if (!isNewIncident && !reopened) {
			this.logger.debug(
				`Alert ${alert.id} joined open incident ${incident.number}; auto-investigation decides on the opening alert only`,
			);
			return;
		}

		if (reopened) {
			const recent = await this.prisma.investigation.findFirst({
				where: {
					incidentId: incident.id,
					triggerType: "re_trigger",
					createdAt: { gte: new Date(clock.now() - REOPEN_RUN_SPACING_MS) },
				},
				orderBy: { createdAt: "desc" },
				select: { createdAt: true },
			});
			if (recent) {
				await this.timelineService.create({
					incidentId: incident.id,
					type: TimelineEntryType.custom,
					title: "Not re-run: a reopen run started within the hour",
					description: `A run started at ${recent.createdAt.toISOString()} when the alert last fired again. The incident is open again without a new run.`,
					source: TimelineSource.system,
					metadata: { alertId: alert.id },
				});
				return;
			}
		}

		const policy = await this.shouldTriggerInvestigation(incident);
		const decision: TriggerDecision =
			reopened && policy.shouldTrigger
				? { ...policy, triggerType: "re_trigger" }
				: policy;

		if (!decision.shouldTrigger) {
			if (decision.reason === NO_SERVICE_REASON) {
				const folder = await this.plainFolderNamedBy(alert);
				if (folder) decision.reason = plainFolderReason(folder);
			}
			this.logger.log(
				`No auto-investigation for incident ${incident.number}: ${decision.reason}`,
			);
			await this.timelineService.create({
				incidentId: incident.id,
				type: TimelineEntryType.custom,
				title:
					decision.reason === NO_SERVICE_REASON
						? "Auto-investigation skipped: no service"
						: "Auto-investigation skipped",
				description: decision.reason ?? "",
				source: TimelineSource.system,
				metadata: {},
			});
			return;
		}

		this.logger.log(
			`Auto-triggering investigation for incident ${incident.number}: ${decision.reason}`,
		);

		await this.triggerInvestigation(incident, decision);
	}

	/** The no-git folder project the alert's `service` label names, if any. */
	private async plainFolderNamedBy(alert: Alert): Promise<string | null> {
		let name = "";
		try {
			const parsed = JSON.parse(alert.labels ?? "null") as {
				service?: unknown;
			} | null;
			name = typeof parsed?.service === "string" ? parsed.service.trim() : "";
		} catch {
			return null;
		}
		if (!name) return null;
		const folders = await this.prisma.repository.findMany({
			where: { plain: true },
			select: { fullName: true },
		});
		const wanted = name.toLowerCase();
		const hit = folders.find((f) => f.fullName.toLowerCase() === wanted);
		return hit?.fullName ?? null;
	}

	/**
	 * Trigger an investigation for an incident
	 */
	async triggerInvestigation(
		incident: Incident & { service?: Service | null },
		decision: TriggerDecision,
	): Promise<void> {
		// Settings → Models → Alert run names its own agent and model (#1101 cat 18).
		const alertUse = (await this.harnessService.getSettings()).useDefaults
			?.alert;
		// Readiness before a run, not a run that fails on sign-in (#673 w9).
		const selection = await this.harnessService.resolveSelection(
			alertUse ? { harness: alertUse.harness } : {},
		);
		if (selection.runnable) {
			// The model the run will start with: the alert run's own, only on its own agent.
			const readiness = await this.harnessService.ensureReady(
				selection.harness,
				alertUse && selection.harness === alertUse.harness
					? alertUse.model
					: undefined,
			);
			if (!readiness.ready) {
				this.logger.log(
					`No auto-investigation for incident ${incident.number}: ${readiness.reason}`,
				);
				await this.timelineService.create({
					incidentId: incident.id,
					type: TimelineEntryType.custom,
					title: `Auto-investigation skipped: ${readiness.reason}`,
					description: readiness.reason,
					source: TimelineSource.system,
					metadata: { harness: selection.harness },
				});
				return;
			}
		}

		let investigation: Investigation;
		let created: boolean;
		try {
			({ investigation, created } = await this.investigationsService.startOrGet(
				{
					incidentId: incident.id,
					...(decision.triggerType
						? { triggerType: decision.triggerType }
						: {}),
					...(decision.reason ? { triggerReason: decision.reason } : {}),
				},
			));
		} catch (error) {
			// The webhook path is fire-and-forget: there is nobody to answer
			// CONFLICT to. An alert that arrives while the workspace is being
			// reset is dropped on purpose — its incident is being deleted.
			if (error instanceof ResetInProgressError) {
				this.logger.warn(
					`Incident ${incident.number}: not triggering an investigation, a reset is in progress`,
				);
				return;
			}
			throw error;
		}
		if (!created) {
			this.logger.log(
				`Incident ${incident.number} already has investigation ${investigation.id} in progress; not triggering another`,
			);
			return;
		}

		let jobId: string | null;
		try {
			// Resolve connectionIds for the run (only ids go in the job payload; the run fetches creds on-demand).
			// Without a serviceId we can't scope integrations to this incident's service,
			// so send no connectionIds rather than every active integration.
			const connectionIds = incident.serviceId
				? (
						await this.integrationsService.getIntegrationsForService(
							incident.serviceId,
						)
					).map((i) => i.connectionId)
				: [];

			// Fetch the incident's alerts so the job payload matches the manual
			// trigger path (follow-up 4a, issue #302 — no silent divergence).
			const incidentAlerts = await this.prisma.alert.findMany({
				where: { incidentId: incident.id },
				orderBy: { triggeredAt: "desc" },
			});

			// An alert-started run is Auto and refuses what it would ask (#818 w5-29).
			const choice = selection.runnable
				? await this.harnessService.effectiveChoice(selection.harness, true)
				: { accessLevel: "auto" as const };

			// Wait for me (Settings, host only): its asks wait in the thread and notify (#1020).
			const asks = (await this.harnessService.getSettings()).alertAsks;
			jobId = await this.dispatchService.addInvestigationJob({
				incidentId: incident.id,
				threadId: investigation.id,
				...choice,
				...(alertUse && selection.harness === alertUse.harness
					? {
							harness: alertUse.harness,
							...(alertUse.model ? { model: alertUse.model } : {}),
						}
					: {}),
				unattended: asks !== "wait",
				...(asks === "wait" ? { waitForAsks: true } : {}),
				startedBy: "alert",
				priority: this.mapSeverityToPriority(incident.severity),
				context: {
					title: incident.title,
					severity: incident.severity,
					alertCount: incident.alertCount,
					serviceName: incident.service?.name,
				},
				connectionIds,
				alerts:
					incidentAlerts.length > 0
						? incidentAlerts.map((a) => toFiringAlert(a))
						: undefined,
			});
		} catch (error) {
			// AC: no dangling pending rows — @OnEvent swallows listener errors, so a throw
			// in the resolve/enqueue path would otherwise leave the row 'pending' forever.
			const message = error instanceof Error ? error.message : String(error);
			await this.prisma.investigation.update({
				where: { id: investigation.id },
				data: {
					status: "failed",
					error: `Failed to trigger investigation: ${message}`,
				},
			});
			await this.timelineService.create({
				incidentId: incident.id,
				type: TimelineEntryType.custom,
				title: "Auto-investigation failed",
				description:
					"The investigation could not be triggered due to an unexpected error.",
				source: TimelineSource.system,
				metadata: {
					investigationId: investigation.id,
					triggerReason: decision.reason,
				},
			});
			this.logger.warn(
				`Trigger failed for investigation ${investigation.id}: ${message}`,
			);
			return;
		}

		if (jobId === null) {
			// AC: no dangling pending rows — mark failed + timeline entry.
			await this.prisma.investigation.update({
				where: { id: investigation.id },
				data: {
					status: "failed",
					error: "Failed to enqueue investigation job (queue unavailable)",
				},
			});
			await this.timelineService.create({
				incidentId: incident.id,
				type: TimelineEntryType.custom,
				title: "Auto-investigation enqueue failed",
				description:
					"The investigation could not be queued (queue unavailable).",
				source: TimelineSource.system,
				metadata: {
					investigationId: investigation.id,
					triggerReason: decision.reason,
				},
			});
			this.logger.warn(
				`Enqueue failed for investigation ${investigation.id}; marked failed`,
			);
			return;
		}

		this.logger.log(
			`Enqueued auto-investigation ${investigation.id} (job ${jobId}) for incident ${incident.number}`,
		);
	}

	private mapSeverityToPriority(
		severity: string,
	): "low" | "normal" | "high" | "critical" {
		switch (severity) {
			case "critical":
				return "critical";
			case "high":
				return "high";
			case "low":
			case "info":
				return "low";
			default:
				return "normal";
		}
	}
}

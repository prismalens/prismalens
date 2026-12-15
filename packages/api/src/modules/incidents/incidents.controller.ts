// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller } from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import {
	canIncidentAction,
	canSetIncidentStatus,
	EMPTY_MESSAGE,
	hasMessage,
	INCIDENT_ACTION_FROM,
	INCIDENT_STATUS_SET_FROM,
	incidentsContract,
	isIncidentEnded,
	placeAttachments,
	toFiringAlert,
	turnCutOf,
} from "@prismalens/contracts";
import {
	AccessLevelSchema,
	type Alert,
	type Incident,
	type IncidentWithRelations,
	type InvestigationJobData,
	type RootCauseCategory,
	type RunChoice,
} from "@prismalens/contracts/schemas";
import type {
	Alert as PrismaAlert,
	Incident as PrismaIncident,
} from "@prismalens/database";
import { requireOperate } from "../../core/auth/owner.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { requireReadyHarness } from "../../core/harness/ready-harness.js";
import { ResetInProgressError } from "../../core/settings/settings.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { consumeAfterSend, DraftsService } from "../composer/drafts.service.js";
import { IntegrationsService } from "../integrations/integrations.service.js";
import { AttachmentsService } from "../investigations/attachments.service.js";
import {
	InvestigationsService,
	isForeignKeyViolation,
} from "../investigations/investigations.service.js";
import { ReferencesService } from "../references/references.service.js";
import type { CreateIncidentDto, UpdateIncidentDto } from "./dto/index.js";
import { IncidentsService, type MergeRefusal } from "./incidents.service.js";

/**
 * The action rules are the contracts package's (state-semantics); the UI greys
 * the same controls for the same reason, so a refusal here means a stale page,
 * a second client, or a hand-written request.
 */
function refuseUnless(
	action: keyof typeof INCIDENT_ACTION_FROM,
	status: string,
): void {
	if (canIncidentAction(action, status)) return;
	throw new ORPCError("CONFLICT", {
		message: `Cannot ${action} an incident that is ${status}; allowed from ${INCIDENT_ACTION_FROM[action].join(", ")}`,
	});
}

/** A merged incident's work happens on its target (#673 w37). */
function refuseIfMerged(incident: {
	number: number;
	mergedIntoId?: string | null;
}): void {
	if (!incident.mergedIntoId) return;
	throw new ORPCError("CONFLICT", {
		message: `INC-${incident.number} was merged; work it on the incident it was merged into`,
	});
}

const MERGE_REFUSAL_CODE: Record<
	MergeRefusal,
	"BAD_REQUEST" | "NOT_FOUND" | "CONFLICT"
> = {
	"same-incident": "BAD_REQUEST",
	"source-missing": "NOT_FOUND",
	"target-missing": "NOT_FOUND",
	"source-merged": "CONFLICT",
	"source-ended": "CONFLICT",
	"source-run-live": "CONFLICT",
	"target-not-open": "CONFLICT",
};

/** The chips a request named; each field it left out falls back to Settings (#673 w52). */
function runChoice({
	acceptRating,
	harness,
	agentInstance,
	model,
	effort,
	agentMode,
}: RunChoice): RunChoice {
	return {
		...(acceptRating ? { acceptRating } : {}),
		...(harness ? { harness } : {}),
		...(agentInstance ? { agentInstance } : {}),
		...(model !== undefined ? { model } : {}),
		...(effort !== undefined ? { effort } : {}),
		...(agentMode ? { agentMode } : {}),
	};
}

/** What a resolved (stored `closed`) incident still takes on PATCH (R1a d3). */
const EDITABLE_AFTER_RESOLVE: ReadonlySet<string> = new Set([
	"actualCause",
	"actualCauseCategory",
	"title",
	"severity",
]);

const tails = new Map<string, Promise<unknown>>();

/** Service-linking PATCHes of one incident run in turn, so a rollback never meets a request that relied on its link. */
function oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
	const result = (tails.get(key) ?? Promise.resolve()).then(run);
	const tail = result.then(
		() => undefined,
		() => undefined,
	);
	tails.set(key, tail);
	void tail.then(() => {
		if (tails.get(key) === tail) tails.delete(key);
	});
	return result;
}

@Controller()
export class IncidentsController {
	constructor(
		private readonly incidentsService: IncidentsService,
		private readonly investigationsService: InvestigationsService,
		private readonly dispatchService: DispatchService,
		private readonly integrationsService: IntegrationsService,
		private readonly harnessService: HarnessService,
		private readonly attachments: AttachmentsService,
		private readonly drafts: DraftsService,
		private readonly references: ReferencesService,
	) {}

	@Implement(incidentsContract)
	incidents() {
		return {
			// POST /incidents - Create a new incident
			create: implement(incidentsContract.create).handler(async ({ input }) => {
				const incident = await this.incidentsService.create(
					input as CreateIncidentDto,
				);
				return this.serializeIncident(incident);
			}),

			// GET /incidents - List incidents with filtering
			list: implement(incidentsContract.list).handler(async ({ input }) => {
				const { data, total } = await this.incidentsService.findAll({
					status: input.status,
					open: input.open,
					severity: input.severity,
					priority: input.priority,
					serviceId: input.serviceId,
					fromDate: input.fromDate,
					toDate: input.toDate,
					search: input.search,
					limit: input.limit,
					offset: input.offset,
				});
				const limit = input.limit;
				const offset = input.offset;
				return {
					data: data.map((i) => this.serializeIncidentWithRelations(i)),
					pagination: {
						total,
						limit,
						offset,
						hasMore: offset + data.length < total,
					},
				};
			}),

			// GET /incidents/stats - Counts over the window, not the page
			getStats: implement(incidentsContract.getStats).handler(
				async ({ input }) =>
					this.incidentsService.getStats({
						serviceId: input.serviceId,
						fromDate: input.fromDate,
						toDate: input.toDate,
					}),
			),

			// GET /incidents/:id - Get a single incident
			get: implement(incidentsContract.get).handler(async ({ input }) => {
				const incident = await this.incidentsService.findDetail(input.id);
				if (!incident) {
					throw new ORPCError("NOT_FOUND", {
						message: `Incident ${input.id} not found`,
					});
				}
				return this.serializeIncidentWithRelations(incident);
			}),

			// PATCH /incidents/:id - Update an incident
			update: implement(incidentsContract.update).handler(async ({ input }) => {
				const { id, ...updateData } = input;
				const fields = Object.keys(updateData).filter(
					(k) => updateData[k as keyof typeof updateData] !== undefined,
				);
				const guarded =
					!!updateData.status ||
					fields.some((f) => !EDITABLE_AFTER_RESOLVE.has(f));
				if (guarded) {
					const existing = await this.incidentsService.findById(id);
					if (!existing) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${id} not found`,
						});
					}
					// After Resolve only the record of it stays editable, plus Reopen (R1a d3).
					const blocked = fields.filter(
						(f) => !EDITABLE_AFTER_RESOLVE.has(f) && f !== "status",
					);
					if (existing.status === "closed" && blocked.length > 0) {
						throw new ORPCError("CONFLICT", {
							message: `A resolved incident takes only its cause, category, title and severity; got ${blocked.join(", ")}`,
						});
					}
					if (updateData.status && updateData.status !== existing.status)
						refuseIfMerged(existing);
					if (
						updateData.status &&
						!canSetIncidentStatus(existing.status, updateData.status)
					) {
						throw new ORPCError("CONFLICT", {
							message: `Cannot set an incident that is ${existing.status} to ${updateData.status}; allowed from ${INCIDENT_STATUS_SET_FROM[updateData.status].join(", ") || "nothing"}`,
						});
					}
				}
				const { serviceId, ...rest } = updateData;
				const others = fields.some((f) => f !== "serviceId");
				const apply = async () => {
					// Only the request whose link write set the service takes it back on failure (#1020).
					let fresh = false;
					if (serviceId) {
						const linked = await this.incidentsService.linkService(
							id,
							serviceId,
						);
						fresh = linked === "linked" && others;
						if (linked === "missing")
							throw new ORPCError("NOT_FOUND", {
								message: `Incident ${id} not found`,
							});
						if (linked === "taken")
							throw new ORPCError("CONFLICT", {
								message: "This incident already has a service.",
							});
					}
					let incident:
						| Awaited<ReturnType<IncidentsService["findById"]>>
						| Awaited<ReturnType<IncidentsService["update"]>>;
					try {
						incident = others
							? await this.incidentsService.update(
									id,
									rest as UpdateIncidentDto,
								)
							: await this.incidentsService.findById(id);
					} catch (error) {
						if (fresh && serviceId)
							await this.incidentsService.unlinkService(id, serviceId);
						throw error;
					}
					if (!incident && fresh && serviceId)
						await this.incidentsService.unlinkService(id, serviceId);
					if (!incident) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${id} not found`,
						});
					}
					return this.serializeIncident(incident);
				};
				return serviceId ? oneAtATime(id, apply) : apply();
			}),

			// POST /incidents/:id/investigate - Start investigation
			investigate: implement(incidentsContract.investigate).handler(
				async ({ input, context }) => {
					requireOperate(context.request);
					const incident = await this.incidentsService.findById(input.id);
					if (!incident) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${input.id} not found`,
						});
					}

					refuseUnless("investigate", incident.status);
					refuseIfMerged(incident);
					const attachments = input.attachments?.length
						? placeAttachments(
								await this.attachments.forJob(input.id, input.attachments),
								input.attachments,
								input.attachmentsAt,
							)
						: [];

					const choice = await this.requireReadyHarness(runChoice(input));

					// A second click returns the running investigation instead of a second session on the user's quota (#637).
					const { investigation, created } = await this.investigationsService
						.startOrGet({
							incidentId: input.id,
							afterResolve: isIncidentEnded(incident.status),
							triggerType: "manual",
							title: input.brief?.trim().split("\n")[0]?.slice(0, 120) || null,
							accessLevel: input.accessLevel ?? null,
						})
						.catch((error: unknown) =>
							this.rethrowRunStartError(error, input.id),
						);
					if (!created) {
						return {
							incidentId: input.id,
							investigationId: investigation.id,
							jobId: null,
							queued: false,
						};
					}

					const jobId = await this.enqueueRun(incident, investigation.id, {
						...(input.brief ? { brief: input.brief } : {}),
						...(input.accessLevel ? { accessLevel: input.accessLevel } : {}),
						...choice,
						...(attachments.length ? { attachments } : {}),
					});
					// Only a stored job is a sent message: a failed admission keeps the draft (#1024).
					if (jobId)
						await consumeAfterSend(
							this.drafts,
							input.draftScope,
							input.draftRev,
						);

					return {
						incidentId: input.id,
						investigationId: investigation.id,
						jobId,
						queued: jobId !== null,
					};
				},
			),

			// POST /incidents/:id/chat - A person's message starts a chat run (#673)
			chat: implement(incidentsContract.chat).handler(
				async ({ input, context: rpc }) => {
					requireOperate(rpc.request);
					const incident = await this.incidentsService.findById(input.id);
					if (!incident) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${input.id} not found`,
						});
					}
					refuseUnless("investigate", incident.status);
					refuseIfMerged(incident);
					if (!hasMessage(input))
						throw new ORPCError("BAD_REQUEST", { message: EMPTY_MESSAGE });
					const attachments = input.attachments?.length
						? placeAttachments(
								await this.attachments.forJob(input.id, input.attachments),
								input.attachments,
								input.attachmentsAt,
							)
						: [];
					const choice = await this.requireReadyHarness(runChoice(input));
					const context = await this.references.compose(input, {
						threadId: null,
						scope: input.draftScope ?? `new:incident:${input.id}`,
					});
					const { investigation, created } = await this.investigationsService
						.startOrGet({
							incidentId: input.id,
							afterResolve: isIncidentEnded(incident.status),
							triggerType: "manual",
							kind: "chat",
							title: (input.text || attachments[0]?.name || "").slice(0, 120),
							accessLevel: input.accessLevel ?? null,
						})
						.catch((error: unknown) =>
							this.rethrowRunStartError(error, input.id),
						);
					// Never hand the message to the live run silently (#673 review M7).
					if (!created) {
						const runs = await this.investigationsService.findByIncidentId(
							input.id,
						);
						const n =
							runs.length - runs.findIndex((r) => r.id === investigation.id);
						throw new ORPCError("CONFLICT", {
							message: `Run #${n} is working; message it or stop it`,
							data: { liveInvestigationId: investigation.id },
						});
					}
					const jobId = await this.enqueueRun(incident, investigation.id, {
						kind: "chat",
						...(input.accessLevel ? { accessLevel: input.accessLevel } : {}),
						...choice,
						chat: {
							text: input.text,
							...(attachments.length ? { attachments } : {}),
							...(context ? { context } : {}),
						},
					});
					// Only a stored job is a sent message: a failed admission keeps the draft (#1024).
					if (jobId) {
						await this.references.cite(investigation.id, input);
						await consumeAfterSend(
							this.drafts,
							input.draftScope,
							input.draftRev,
						);
					}
					return {
						incidentId: input.id,
						investigationId: investigation.id,
						jobId,
						queued: jobId !== null,
					};
				},
			),

			// POST /incidents/:id/attachments - A file for the agent (R4.3)
			uploadAttachment: implement(incidentsContract.uploadAttachment).handler(
				({ input }) => this.attachments.upload(input.id, input.file),
			),

			// GET /incidents/:id/attachments/:attachmentId
			attachment: implement(incidentsContract.attachment).handler(({ input }) =>
				this.attachments.read(input.id, input.attachmentId),
			),

			// POST /incidents/:id/resolve - Resolve an incident
			resolve: implement(incidentsContract.resolve).handler(
				async ({ input }) => {
					const existing = await this.incidentsService.findById(input.id);
					if (!existing) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${input.id} not found`,
						});
					}
					refuseUnless("resolve", existing.status);
					const incident = await this.incidentsService.resolve(input.id);
					if (!incident) {
						throw new ORPCError("NOT_FOUND", {
							message: `Incident ${input.id} not found`,
						});
					}
					return this.serializeIncident(incident);
				},
			),

			// POST /incidents/:id/close - Close a resolved incident
			close: implement(incidentsContract.close).handler(async ({ input }) => {
				const existing = await this.incidentsService.findById(input.id);
				if (!existing) {
					throw new ORPCError("NOT_FOUND", {
						message: `Incident ${input.id} not found`,
					});
				}
				refuseUnless("close", existing.status);
				const incident = await this.incidentsService.close(input.id, {
					actualCause: input.actualCause,
					actualCauseCategory: input.actualCauseCategory,
				});
				if (!incident) {
					throw new ORPCError("NOT_FOUND", {
						message: `Incident ${input.id} not found`,
					});
				}
				return this.serializeIncident(incident);
			}),

			// POST /incidents/:id/merge - Move its alerts to another open incident (#673 w37)
			merge: implement(incidentsContract.merge).handler(async ({ input }) => {
				const outcome = await this.incidentsService.merge(
					input.id,
					input.targetId,
				);
				if (!outcome.ok) {
					throw new ORPCError(MERGE_REFUSAL_CODE[outcome.reason], {
						message: outcome.message,
					});
				}
				return this.serializeIncident(outcome.target);
			}),
		};
	}

	/** No run starts on an agent that is missing or not signed in (#520, #673 w9); the run's own agent when it names one (w52). */
	private async rethrowRunStartError(
		error: unknown,
		incidentId: string,
	): Promise<never> {
		if (error instanceof ResetInProgressError) {
			throw new ORPCError("CONFLICT", { message: error.message });
		}
		if (
			isForeignKeyViolation(error) &&
			!(await this.incidentsService.findById(incidentId))
		) {
			throw new ORPCError("NOT_FOUND", {
				message: `Incident ${incidentId} not found`,
			});
		}
		throw error;
	}

	private requireReadyHarness(requested: RunChoice = {}): Promise<RunChoice> {
		return requireReadyHarness(this.harnessService, requested);
	}

	/** The job for a new run; only connectionIds ride in it, credentials are fetched on demand. */
	private async enqueueRun(
		incident: NonNullable<Awaited<ReturnType<IncidentsService["findById"]>>>,
		investigationId: string,
		extra: Partial<InvestigationJobData>,
	): Promise<string | null> {
		const integrations =
			await this.integrationsService.getIntegrationsForService(
				incident.serviceId ?? undefined,
			);
		return this.dispatchService.addInvestigationJob({
			incidentId: incident.id,
			threadId: investigationId,
			priority: this.mapPriorityToJobPriority(incident.priority),
			context: {
				title: incident.title,
				severity: incident.severity,
				alertCount: incident.alertCount,
				serviceName: incident.service?.name,
			},
			connectionIds: integrations.map((i) => i.connectionId),
			alerts: incident.alerts
				? incident.alerts.map((a: Record<string, unknown>) => toFiringAlert(a))
				: undefined,
			...extra,
		});
	}

	private mapPriorityToJobPriority(
		priority: string,
	): "low" | "normal" | "high" | "critical" {
		switch (priority) {
			case "p1":
				return "critical";
			case "p2":
				return "high";
			case "p3":
				return "normal";
			case "p4":
			case "p5":
				return "low";
			default:
				return "normal";
		}
	}

	private serializeIncident(incident: PrismaIncident): Incident {
		return {
			...incident,
			reopenedAt: incident.reopenedAt?.toISOString() ?? null,
			reopenReason:
				(incident.reopenReason as Incident["reopenReason"] | null) ?? null,
			closedAt: incident.closedAt?.toISOString() ?? null,
			timeToClose: incident.timeToClose ?? null,
			priorIncidentId: incident.priorIncidentId ?? null,
			mergedIntoId: incident.mergedIntoId ?? null,

			description: incident.description ?? null,
			serviceId: incident.serviceId ?? null,
			assignedToId: incident.assignedToId ?? null,
			correlationReason: incident.correlationReason ?? null,
			customerImpact: incident.customerImpact ?? null,
			actualCause: incident.actualCause ?? null,
			actualCauseCategory:
				(incident.actualCauseCategory as RootCauseCategory | null) ?? null,
			affectedSystems: incident.affectedSystems
				? JSON.parse(incident.affectedSystems)
				: null,
			timeToAcknowledge: incident.timeToAcknowledge ?? null,
			timeToResolve: incident.timeToResolve ?? null,
			tags: incident.tags ? JSON.parse(incident.tags) : null,
			triggeredAt: incident.triggeredAt?.toISOString(),
			acknowledgedAt: incident.acknowledgedAt?.toISOString() ?? null,
			resolvedAt: incident.resolvedAt?.toISOString() ?? null,
			createdAt: incident.createdAt?.toISOString(),
			updatedAt: incident.updatedAt?.toISOString(),
		} as Incident;
	}

	private serializeAlert(alert: PrismaAlert | Record<string, any>): Alert {
		// Explicit whitelist — never spread the raw Prisma row. The `tenantId` column
		// (dormant multi-tenancy hedge) and any future internal columns
		// must stay out of the API response. oRPC output validation strips unknowns,
		// but defense-in-depth applies.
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
			tags: alert.tags
				? typeof alert.tags === "string"
					? JSON.parse(alert.tags)
					: alert.tags
				: null,
			labels: alert.labels
				? typeof alert.labels === "string"
					? JSON.parse(alert.labels)
					: alert.labels
				: null,
			occurrenceCount: alert.occurrenceCount,
			triggeredAt:
				alert.triggeredAt instanceof Date
					? alert.triggeredAt.toISOString()
					: alert.triggeredAt,
			acknowledgedAt:
				alert.acknowledgedAt instanceof Date
					? alert.acknowledgedAt.toISOString()
					: (alert.acknowledgedAt ?? null),
			resolvedAt:
				alert.resolvedAt instanceof Date
					? alert.resolvedAt.toISOString()
					: (alert.resolvedAt ?? null),
			lastOccurrence:
				alert.lastOccurrence instanceof Date
					? alert.lastOccurrence.toISOString()
					: alert.lastOccurrence,
			createdAt:
				alert.createdAt instanceof Date
					? alert.createdAt.toISOString()
					: alert.createdAt,
			updatedAt:
				alert.updatedAt instanceof Date
					? alert.updatedAt.toISOString()
					: alert.updatedAt,
		} as Alert;
	}

	private serializeIncidentWithRelations(
		incident: Record<string, any>,
	): IncidentWithRelations {
		const serialized = this.serializeIncident(
			incident as PrismaIncident,
		) as any;

		if (incident.service) {
			// Explicit whitelist — never spread the raw Prisma row. The `tenantId` column
			// (dormant multi-tenancy hedge), `discoveryMetadata`, and any
			// future internal columns must stay out of the API response.
			serialized.service = {
				id: incident.service.id,
				name: incident.service.name,
				displayName: incident.service.displayName ?? null,
				description: incident.service.description ?? null,
				type: incident.service.type,
				tier: incident.service.tier,
				team: incident.service.team ?? null,
				slackChannel: incident.service.slackChannel ?? null,
				tags: incident.service.tags
					? typeof incident.service.tags === "string"
						? JSON.parse(incident.service.tags)
						: incident.service.tags
					: null,
				metadata: incident.service.metadata
					? typeof incident.service.metadata === "string"
						? JSON.parse(incident.service.metadata)
						: incident.service.metadata
					: null,
				createdAt:
					incident.service.createdAt instanceof Date
						? incident.service.createdAt.toISOString()
						: incident.service.createdAt,
				updatedAt:
					incident.service.updatedAt instanceof Date
						? incident.service.updatedAt.toISOString()
						: incident.service.updatedAt,
			};
		}

		if (incident.alerts) {
			serialized.alerts = incident.alerts.map((a: any) =>
				this.serializeAlert(a),
			);
		}

		if (incident.investigations) {
			serialized.investigations = incident.investigations.map((i: any) => ({
				id: i.id,
				status: i.status,
				kind: i.kind === "chat" ? "chat" : "report",
				agentMode: i.agentMode ?? null,
				accessLevel: AccessLevelSchema.safeParse(i.accessLevel).data ?? null,
				title: i.title ?? null,
				startedAt: iso(i.startedAt),
				...(i.hasReport !== undefined ? { hasReport: i.hasReport } : {}),
				rootCause: i.rootCause ?? null,
				rootCauseCategory: i.rootCauseCategory ?? null,
				...(i.error !== undefined ? { error: i.error } : {}),
				harness: i.harness ?? null,
				model: i.model ?? null,
				stopRequestedAt: iso(i.stopRequestedAt),
				awaitingApprovalAt: iso(i.awaitingApprovalAt),
				endReason: i.endReason ?? null,
				cut: turnCutOf(i),
				lastEventAt: iso(i.lastEventAt),
				latestText: i.latestText ?? null,
				evidenceCount: i.evidenceCount ?? null,
				createdAt:
					i.createdAt instanceof Date ? i.createdAt.toISOString() : i.createdAt,
				completedAt:
					i.completedAt instanceof Date
						? i.completedAt.toISOString()
						: (i.completedAt ?? null),
			}));
		}

		if (incident.priorIncident !== undefined) {
			serialized.priorIncident = incident.priorIncident;
		}
		if (incident.refiredAs !== undefined) {
			serialized.refiredAs = incident.refiredAs
				? {
						id: incident.refiredAs.id,
						number: incident.refiredAs.number,
						createdAt: iso(incident.refiredAs.createdAt),
					}
				: null;
		}

		if (incident.mergedInto !== undefined) {
			serialized.mergedInto = incident.mergedInto;
		}

		if (incident.services) {
			serialized.services = incident.services.map(
				(s: { id: string; name: string; displayName: string | null }) => ({
					id: s.id,
					name: s.name,
					displayName: s.displayName ?? null,
				}),
			);
		}

		return serialized as IncidentWithRelations;
	}
}

function iso(value: Date | string | null | undefined): string | null {
	if (!value) return null;
	return value instanceof Date ? value.toISOString() : value;
}

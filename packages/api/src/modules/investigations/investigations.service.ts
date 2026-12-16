// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { forwardRef, Inject, Injectable, Logger } from "@nestjs/common";
import { deleteRunData, getAppDataDir } from "@prismalens/config";
import type { AccessLevel } from "@prismalens/config/harness";
import type {
	CanonicalEvent,
	FollowUpKind,
	HelperPlace,
	InvestigationKind,
	LiveTurn,
	RunEndReason,
	TurnOutcome,
	WorkflowStatus,
} from "@prismalens/contracts";
import {
	AllowedAskSchema,
	CanonicalEventSchema,
	effectiveLiveTurn,
	INVESTIGATION_REPORT_BRANCH,
	isWorkflowTerminal,
	LIVE_TURN_LABEL,
	LIVE_WORKFLOW_STATUSES,
	SUBAGENT_EVENTS_MAX,
} from "@prismalens/contracts";
import {
	type PreRunDetail,
	PreRunDetailSchema,
	PreRunSnapshotSchema,
	THREAD_TITLE_LENGTH,
	type TurnInput,
	type TurnInputPart,
	TurnInputPartSchema,
} from "@prismalens/contracts/schemas";
import {
	type Investigation,
	Prisma,
	type Recommendation,
} from "@prismalens/database";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	ResetInProgressError,
	SettingsService,
} from "../../core/settings/settings.service.js";
import { TimelineEntryType, TimelineSource } from "../../shared/enums/index.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { IncidentsService } from "../incidents/incidents.service.js";
import { OverlayService } from "../overlay/overlay.service.js";
import { owePush, pushOwedBy } from "../push/push-outbox.js";
import { withAsk } from "../schedules/allowed-asks.js";
import { instantTitle } from "../threads/thread-titles.js";
import { TimelineService } from "../timeline/timeline.service.js";
import { endAgentWakes } from "../wakes/agent-wakes.js";
import {
	CreateInvestigationDto,
	type InternalInvestigationResultDto,
} from "./dto/index.js";
import { meetsPromotionRule } from "./promotion.js";
import { runScope, sharesAdmission } from "./run-scope.js";
import { recordLane, recordSubagent } from "./subagent-sessions.js";

export type { Investigation };

/**
 * The run's stored pre-run context without the files' text or the excerpts: a
 * snapshot reads as `ready`, a state marker as itself; null on a run from before #848.
 */
export function preRunDetailOf(
	raw: string | null | undefined,
): PreRunDetail | null {
	if (!raw) return null;
	try {
		const json: unknown = JSON.parse(raw);
		if (typeof json === "object" && json !== null && "state" in json) {
			const marker = PreRunDetailSchema.safeParse(json);
			return marker.success && marker.data.state !== "ready"
				? marker.data
				: null;
		}
		const parsed = PreRunSnapshotSchema.safeParse(json);
		if (!parsed.success) return null;
		const snap = parsed.data;
		return {
			state: "ready",
			...snap,
			sources: snap.sources.map(({ excerpt: _excerpt, ...s }) => s),
			files: snap.files.map(({ name, about }) => ({ name, about })),
		};
	} catch {
		return null;
	}
}

/**
 * Prisma P2003: a write referenced a row that does not exist. On this path it
 * only ever means the incident was deleted underneath the create.
 */
export function isForeignKeyViolation(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "P2003"
	);
}

/**
 * Why a finished run cannot take a follow-up, or null when it can (#747): only
 * a run that kept no workspace. A session that cannot be loaded is handed off.
 */
export function followUpBlockedReason(
	inv: Pick<Investigation, "workspace">,
): string | null {
	return inv.workspace ? null : "No workspace to continue in";
}

export type InvestigationWithRelations = Investigation & {
	/** Null for a service check no finding has linked to an incident (#979). */
	incident: {
		id: string;
		number: number;
		title: string;
		severity: string;
		status: string;
		/** Selected by findById only, for the report export (#673 w41). */
		actualCause?: string | null;
		actualCauseCategory?: string | null;
		closedAt?: Date | null;
		mergedIntoId?: string | null;
		/** The incident a merge moved this one's alerts to (#673 w37). */
		mergedInto?: { number: number } | null;
	} | null;
	recommendations: Recommendation[];
};

/** Waits before each retry of a busy status write: three attempts in all. */
const STATUS_WRITE_BACKOFF_MS = [100, 400];

/** SQLite busy or locked, or a Prisma transaction that could not start or expired. */
function isBusyWrite(err: unknown): boolean {
	const code = (err as { code?: unknown } | null)?.code;
	const message = err instanceof Error ? err.message : String(err);
	return (
		code === "P2034" ||
		/database is locked|SQLITE_BUSY|Transaction API error/.test(message)
	);
}

@Injectable()
export class InvestigationsService {
	private readonly logger = new Logger(InvestigationsService.name);

	constructor(
		private readonly prisma: PrismaService,
		@Inject(forwardRef(() => TimelineService))
		private readonly timelineService: TimelineService,
		private readonly overlayService: OverlayService,
		private readonly settingsService: SettingsService,
		@Inject(forwardRef(() => IncidentsService))
		private readonly incidentsService: IncidentsService,
	) {}

	/**
	 * Create a new investigation for an incident
	 */
	/**
	 * The incident's pending or running investigation, or a new one. Check and insert share
	 * one transaction, so two clicks or a click and a trigger cannot both start a run (#637).
	 */
	async startOrGet(
		dto: Omit<CreateInvestigationDto, "incidentId"> & {
			/** Null for a scheduled service check, which is scoped by `scheduleId` instead (#979). */
			incidentId: string | null;
			attemptId?: string;
			scheduleId?: string;
			serviceId?: string;
			/** A project thread's repository (#1020). */
			repositoryId?: string;
			/** A no-subject helper's empty page (#1020). */
			helperPlace?: HelperPlace;
			triggerType?: string;
			triggerReason?: string;
			/** The incident was already resolved or closed; it stays so (#743). */
			afterResolve?: boolean;
			/** A run is a thread (#673); set at create, never scanned for later. */
			kind?: InvestigationKind;
			title?: string | null;
			accessLevel?: AccessLevel | null;
			/** Runs in the create's transaction; a throw leaves no run behind (#1020). */
			onCreate?: (tx: Prisma.TransactionClient, id: string) => Promise<void>;
		},
	): Promise<{ investigation: Investigation; created: boolean }> {
		// Every run starts here — the manual button, a webhook trigger and the
		// incident route all funnel through this one method — so this is the
		// single place a reset has to be able to stand in front of (#662 review).
		if (this.settingsService.isResetting()) throw new ResetInProgressError();

		// Read before the write, compared after: a reset that starts and
		// finishes while the create is in flight is invisible to a check made
		// afterwards, but it moves this token.
		const generation = this.settingsService.resetGeneration();

		let result: { investigation: Investigation; created: boolean };
		try {
			result = await this.prisma.$transaction(async (tx) => {
				if (dto.attemptId) {
					const existing = await tx.investigation.findUnique({
						where: { id: dto.attemptId },
					});
					if (existing) return { investigation: existing, created: false };
				}
				const running = sharesAdmission(dto)
					? await tx.investigation.findFirst({
							where: {
								...runScope(dto),
								status: { in: [...LIVE_WORKFLOW_STATUSES] },
							},
							orderBy: { createdAt: "desc" },
						})
					: null;
				if (running) return { investigation: running, created: false };
				const investigation = await tx.investigation.create({
					data: {
						...(dto.attemptId ? { id: dto.attemptId } : {}),
						incidentId: dto.incidentId,
						...(dto.scheduleId ? { scheduleId: dto.scheduleId } : {}),
						...(dto.serviceId ? { serviceId: dto.serviceId } : {}),
						...(dto.repositoryId ? { repositoryId: dto.repositoryId } : {}),
						...(dto.helperPlace ? { helperPlace: dto.helperPlace } : {}),
						status: "pending",
						...(dto.triggerType ? { triggerType: dto.triggerType } : {}),
						...(dto.triggerReason ? { triggerReason: dto.triggerReason } : {}),
						...(dto.kind ? { kind: dto.kind } : {}),
						liveTurn: dto.kind === "chat" ? "answer" : "report",
						// One line from the first sentence; a small model may rename it later (#1101).
						...(dto.title
							? {
									title:
										instantTitle(dto.title, THREAD_TITLE_LENGTH.default) ||
										dto.title.slice(0, THREAD_TITLE_LENGTH.default),
								}
							: {}),
						...(dto.accessLevel ? { accessLevel: dto.accessLevel } : {}),
					},
				});
				await dto.onCreate?.(tx, investigation.id);
				if (dto.onCreate && this.settingsService.resetSince(generation))
					throw new ResetInProgressError();
				return { investigation, created: true };
			});
		} catch (error) {
			// The create that was already in flight when the flag went up: the
			// incident it points at is gone, and SQLite answers with a foreign
			// key violation. That is the same situation, so it gets the same
			// answer rather than a 500.
			//
			// Only when a reset actually happened, though. `incidentId` is
			// validated as a UUID and not for existence, so a stale or mistyped
			// one reaches the same P2003 — and answering that with "a reset is
			// in progress" is both wrong and unactionable, since retrying never
			// helps. Worse on the webhook path, which swallows this error: a
			// genuine referential problem would vanish into a log line.
			if (
				isForeignKeyViolation(error) &&
				this.settingsService.resetSince(generation)
			) {
				throw new ResetInProgressError();
			}
			throw error;
		}
		if (!result.created) return result;
		const { investigation } = result;

		this.logger.log(
			`Created investigation ${investigation.id} for incident ${dto.incidentId}`,
		);
		try {
			await this.timelineService.create({
				incidentId: dto.incidentId,
				type: TimelineEntryType.investigation_started,
				title:
					dto.kind === "chat"
						? "Chat queued"
						: dto.afterResolve
							? "Investigation started after resolve"
							: "Investigation started",
				description: "Queued for the agent.",
				source: TimelineSource.system,
				metadata: { investigationId: investigation.id },
			});
		} catch (error) {
			if (!dto.onCreate) throw error;
			this.logger.warn(
				"Could not record the start of thread " + investigation.id,
			);
		}
		return result;
	}

	/**
	 * Find investigation by ID with all relations
	 */
	async findById(id: string): Promise<InvestigationWithRelations | null> {
		const investigation = await this.prisma.investigation.findUnique({
			where: { id },
			include: {
				incident: {
					select: {
						id: true,
						number: true,
						title: true,
						severity: true,
						status: true,
						actualCause: true,
						actualCauseCategory: true,
						closedAt: true,
						mergedIntoId: true,
					},
				},
				recommendations: {
					orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
				},
			},
		});
		const mergedIntoId = investigation?.incident?.mergedIntoId;
		if (!investigation || !mergedIntoId) return investigation;
		const mergedInto = await this.prisma.incident.findUnique({
			where: { id: mergedIntoId },
			select: { number: true },
		});
		return {
			...investigation,
			incident: investigation.incident && {
				...investigation.incident,
				mergedInto,
			},
		};
	}

	/**
	 * Find investigations by incident ID
	 */
	async findByIncidentId(incidentId: string): Promise<Investigation[]> {
		return this.prisma.investigation.findMany({
			where: { incidentId },
			orderBy: { createdAt: "desc" },
		});
	}

	/**
	 * Find all investigations
	 */
	async findAll(options?: {
		incidentId?: string;
		status?: string;
		limit?: number;
		offset?: number;
	}): Promise<{ data: InvestigationWithRelations[]; total: number }> {
		const where = {
			...(options?.incidentId && { incidentId: options.incidentId }),
			...(options?.status && { status: options.status }),
		};

		const [data, total] = await Promise.all([
			this.prisma.investigation.findMany({
				where,
				include: {
					incident: {
						select: {
							id: true,
							number: true,
							title: true,
							severity: true,
							status: true,
						},
					},
					recommendations: true,
				},
				orderBy: { createdAt: "desc" },
				take: options?.limit,
				skip: options?.offset,
			}),
			this.prisma.investigation.count({ where }),
		]);

		return { data, total };
	}

	/**
	 * Apply a status write with the cancelled-is-sticky rule (CANCEL slice): a user's terminal "cancelled" is never overwritten by a late or
	 * retried worker write, and once Stop was asked for a run can only end
	 * cancelled (#673 w59). The guards ride in the UPDATE's WHERE so check-and-write
	 * is one statement; a blocked (or missing-row) write returns null.
	 */
	/**
	 * A status write that never reads as a skip when it threw: a busy or expired write retries,
	 * then logs and rethrows. Only a guarded write that matched no row returns null (#1334).
	 */
	private async writeStatus(
		id: string,
		status: string,
		updateData: Record<string, unknown>,
	): Promise<Investigation | null> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.applyStatusUpdate(id, status, updateData);
			} catch (err) {
				const backoff = STATUS_WRITE_BACKOFF_MS[attempt - 1];
				if (backoff !== undefined && isBusyWrite(err)) {
					await clock.sleep(backoff);
					continue;
				}
				this.logger.error(
					`Status write "${status}" for investigation ${id} failed: ${err instanceof Error ? err.message : String(err)}`,
				);
				throw err;
			}
		}
	}

	private async applyStatusUpdate(
		id: string,
		status: string,
		updateData: Record<string, unknown>,
	): Promise<Investigation | null> {
		const ending = isWorkflowTerminal(status);
		const write = {
			where: {
				id,
				// A Stop only ends a live row: a stale one never relabels a finished run (#804 OBJ-025).
				...(status === "cancelled"
					? { status: { in: [...LIVE_WORKFLOW_STATUSES] } }
					: { NOT: { status: "cancelled" } }),
				...(ending && status !== "cancelled" ? { stopRequestedAt: null } : {}),
			},
			data: ending
				? { ...updateData, liveTurn: null, stopRequestedAt: null }
				: updateData,
		};
		// A failure owes one push, written with the failure or not at all; a repeated write owes none (#859).
		const { count } =
			status === "failed"
				? await this.prisma.$transaction(async (tx) => {
						const alreadyFailed = await tx.investigation.count({
							where: { id, status: "failed" },
						});
						const written = await tx.investigation.updateMany(write);
						if (written.count > 0 && alreadyFailed === 0)
							await owePush(tx, { kind: "run_failed", investigationId: id });
						return written;
					})
				: await this.prisma.investigation.updateMany(write);
		if (count === 0) {
			this.logger.warn(
				`Status write "${status}" for investigation ${id} skipped (missing, cancelled, or stop asked for)`,
			);
			return null;
		}
		return this.prisma.investigation.findUnique({ where: { id } });
	}

	/**
	 * Update investigation status
	 */
	async updateStatus(
		id: string,
		status: string,
	): Promise<Investigation | null> {
		const updateData: Record<string, unknown> = {
			status,
			updatedAt: clock.date(),
		};

		if (status === "running") {
			updateData.startedAt = clock.date();
		}

		if (isWorkflowTerminal(status)) {
			updateData.completedAt = clock.date();
		}

		return await this.writeStatus(id, status, updateData);
	}

	async updateStatusInternal(
		id: string,
		status: string,
		startedAt?: Date,
		error?: string,
		harnessThreadId?: string,
		facts?: {
			harness?: string;
			agentInstance?: string | null;
			model?: string;
			effort?: string;
			acpSessionId?: string;
			workspace?: string;
			agentMode?: string;
			accessLevel?: AccessLevel;
			/** A follow-up `continue` ending: how its message ended (#673 w59). */
			lastTurnOutcome?: TurnOutcome;
			endReason?: RunEndReason;
		},
	): Promise<Investigation | null> {
		const updateData: Record<string, unknown> = {
			status,
			updatedAt: clock.date(),
		};

		if (status === "running" && startedAt) {
			updateData.startedAt = startedAt;
		} else if (status === "running") {
			updateData.startedAt = clock.date();
		}

		if (isWorkflowTerminal(status)) {
			updateData.completedAt = clock.date();
		}

		if (error) {
			updateData.error = error;
		}

		if (harnessThreadId) {
			updateData.harnessThreadId = harnessThreadId;
		}
		if (facts?.harness) {
			updateData.harness = facts.harness;
			updateData.agentInstance = facts.agentInstance ?? null;
		}
		if (facts?.model) updateData.model = facts.model;
		if (facts?.effort) updateData.effort = facts.effort;
		if (facts?.acpSessionId) updateData.acpSessionId = facts.acpSessionId;
		if (facts?.workspace) updateData.workspace = facts.workspace;
		if (facts?.agentMode) updateData.agentMode = facts.agentMode;
		if (facts?.accessLevel) updateData.accessLevel = facts.accessLevel;
		if (facts?.lastTurnOutcome)
			updateData.lastTurnOutcome = facts.lastTurnOutcome;
		updateData.endReason =
			status === "failed" ? (facts?.endReason ?? null) : null;

		return await this.writeStatus(id, status, updateData);
	}

	/** Record that the operator asked a running run to stop (#743). */
	async markStopRequested(id: string): Promise<void> {
		await this.prisma.investigation.updateMany({
			where: {
				id,
				stopRequestedAt: null,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
			data: { stopRequestedAt: clock.date() },
		});
	}

	/** `Run #N` as the sidebar counts it: every thread on the incident, oldest first. */
	async runNumber(
		inv: Pick<Investigation, "incidentId" | "scheduleId" | "createdAt"> & {
			id?: string;
		},
	): Promise<number> {
		return this.prisma.investigation.count({
			where: { ...runScope(inv), createdAt: { lte: inv.createdAt } },
		});
	}

	/**
	 * Why a message that names its verb cannot go to this live row, or null
	 * (#673 w59, OBJ-004, OBJ-021): a stale page must be refused, never reread.
	 */
	async liveKindRefusal(
		inv: Pick<
			Investigation,
			"incidentId" | "scheduleId" | "createdAt" | "kind" | "liveTurn"
		> & { id?: string },
		kind: FollowUpKind,
	): Promise<string | null> {
		const wants: LiveTurn = kind === "continue" ? "report" : "answer";
		if (inv.liveTurn && effectiveLiveTurn(inv) === wants) return null;
		const n = await this.runNumber(inv);
		if (!inv.liveTurn) return `Run #${n} is starting; wait`;
		const doing = LIVE_TURN_LABEL[effectiveLiveTurn(inv)].replace(
			"Working",
			"working",
		);
		return `Run #${n} is ${doing}; wait or stop it`;
	}

	/**
	 * Write what a live row owes when its job was queued before the column
	 * existed (#673 w59, OBJ-021). Never overwrites an admission's own write.
	 */
	async initLiveTurn(id: string, turn: LiveTurn): Promise<void> {
		await this.prisma.investigation.updateMany({
			where: {
				id,
				liveTurn: null,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
			},
			data: { liveTurn: turn },
		});
	}

	/**
	 * The end of a follow-up that is not a `continue` (#673 w59, DESIGN §3.3):
	 * standing, `lastTurnOutcome` and the live columns in one statement, and
	 * only on a live row. A non-stop end is refused once Stop was asked for.
	 */
	async settleFollowUp(
		id: string,
		end: {
			status: WorkflowStatus;
			completedAt: Date | null;
			error: string | null;
			lastTurnOutcome: TurnOutcome;
		},
		opts: { stopped: boolean },
	): Promise<boolean> {
		const { count } = await this.prisma.investigation.updateMany({
			where: {
				id,
				status: { in: [...LIVE_WORKFLOW_STATUSES] },
				...(opts.stopped ? {} : { stopRequestedAt: null }),
			},
			data: {
				...end,
				liveTurn: null,
				stopRequestedAt: null,
				updatedAt: clock.date(),
			},
		});
		if (count === 0)
			this.logger.warn(
				`Follow-up end "${end.lastTurnOutcome}" for investigation ${id} skipped (not live, or stop asked for)`,
			);
		return count === 1;
	}

	async cancelPending(
		id: string,
		incidentId: string | null,
		description = "The investigation was cancelled before it started.",
	): Promise<Investigation | null> {
		const updated = await this.updateStatus(id, "cancelled");
		if (!updated) return null;
		await this.timelineService.create({
			incidentId,
			type: TimelineEntryType.investigation_completed,
			title:
				updated?.kind === "chat" ? "Chat stopped" : "Investigation stopped",
			description,
			source: TimelineSource.system,
			metadata: { investigationId: id },
		});
		return updated;
	}

	async writeResultWithRelations(
		id: string,
		dto: InternalInvestigationResultDto,
	): Promise<InvestigationWithRelations | null> {
		try {
			const investigation = await this.prisma.investigation.findUnique({
				where: { id },
				select: {
					incidentId: true,
					serviceId: true,
					title: true,
					status: true,
					kind: true,
				},
			});

			if (!investigation) return null;
			const chat = investigation.kind === "chat";

			// One statement checks and writes (#673 w59): only a live row takes it, a
			// stop asked for wins, and a thread's report is written once.
			const applied = await this.prisma.$transaction(async (tx) => {
				// 1. Update investigation with results
				const { count } = await tx.investigation.updateMany({
					where: {
						id,
						status: { in: [...LIVE_WORKFLOW_STATUSES] },
						stopRequestedAt: null,
						...(dto.report ? { report: null } : {}),
					},
					data: {
						summary: dto.summary,
						rootCause: dto.rootCause,
						rootCauseCategory: dto.rootCauseCategory,
						report: dto.report ? JSON.stringify(dto.report) : null,
						error: dto.error,
						status: dto.status,
						completedAt: clock.date(),
						updatedAt: clock.date(),
						liveTurn: null,
						stopRequestedAt: null,
						...(dto.lastTurnOutcome
							? { lastTurnOutcome: dto.lastTurnOutcome }
							: {}),
					},
				});
				if (count === 0) return false;
				if (dto.status === "failed" || !chat)
					await owePush(tx, {
						kind: dto.status === "failed" ? "run_failed" : "finding_ready",
						investigationId: id,
					});

				// A finding links an unlinked service check to an incident (#979).
				const linked =
					!investigation.incidentId &&
					investigation.serviceId &&
					!chat &&
					dto.status === "completed" &&
					meetsPromotionRule(dto.report)
						? await this.linkFinding(tx, {
								id,
								serviceId: investigation.serviceId,
								title: investigation.title,
								summary: dto.summary ?? dto.report?.summary ?? "",
							})
						: null;
				const incidentId = linked ?? investigation.incidentId;

				// 2. Create recommendations
				if (dto.recommendations && dto.recommendations.length > 0) {
					await tx.recommendation.createMany({
						data: dto.recommendations.map((rec) => ({
							...(rec.id ? { id: rec.id } : {}),
							investigationId: id,
							title: rec.title,
							description: rec.description,
							priority: rec.priority ?? "medium",
							category: rec.category,
							urgency: rec.urgency,
							actionable: rec.actionable ?? true,
							estimatedEffort: rec.estimatedEffort,
							status: "pending",
						})),
					});
				}

				// A run never moves the incident's status (#673 w19, w20).
				// 3. Create timeline entry for completion
				const timelineTitle = chat
					? dto.status === "failed"
						? "Chat error"
						: "Chat ended"
					: dto.status === "failed"
						? "Investigation failed"
						: "Investigation completed";
				const timelineDescription =
					dto.status === "failed"
						? `${chat ? "Chat" : "Investigation"} failed: ${dto.error ?? "Unknown error"}`
						: chat
							? "The agent answered; the conversation holds it."
							: dto.rootCause
								? `Root cause identified: ${dto.rootCause}`
								: "Investigation completed";

				if (incidentId)
					await tx.timelineEntry.create({
						data: {
							incidentId,
							type:
								dto.status === "failed"
									? "investigation_failed"
									: "investigation_completed",
							title: timelineTitle,
							description: timelineDescription,
							source: "ai_worker",
							metadata: JSON.stringify({
								investigationId: id,
								rootCause: dto.rootCause,
								rootCauseCategory: dto.rootCauseCategory,
								recommendationCount: dto.recommendations?.length ?? 0,
							}),
						},
					});
				return true;
			});
			if (!applied) {
				this.logger.warn(
					`Result write for investigation ${id} skipped (row not live, stop asked for, or report already written)`,
				);
				return null;
			}

			this.logger.log(
				`Wrote full result for investigation ${id} with ${dto.recommendations?.length ?? 0} recommendations`,
			);

			// Reduce overlay — enrich the report app-side AFTER it
			// lands. AWAITED so the worker's __done__ sentinel (published once its
			// writeResult call returns) cannot beat the overlay row to the UI's
			// completion refetch; still guarded, because overlay failure must NEVER
			// fail the investigation write.
			// A chat has no report, so nothing to enrich (#673).
			if (dto.status === "completed" && dto.report) {
				await this.overlayService.computeOverlay(id).catch((error) => {
					this.logger.error(
						`Overlay computation failed for investigation ${id}`,
						error,
					);
				});
			}

			return this.findById(id);
		} catch (error) {
			this.logger.error(
				`Failed to write result for investigation ${id}`,
				error,
			);
			return null;
		}
	}

	/**
	 * Link a service check to the newest unresolved incident on its service, or a new one,
	 * inside the result transaction. The link only takes while the run has no incident, so
	 * a repeated write is a no-op (#979, adversary OBJ-010).
	 */
	private async linkFinding(
		tx: Prisma.TransactionClient,
		run: {
			id: string;
			serviceId: string;
			title: string | null;
			summary: string;
		},
	): Promise<string | null> {
		const open = await tx.incident.findFirst({
			where: {
				serviceId: run.serviceId,
				status: { notIn: ["resolved", "closed"] },
			},
			orderBy: { createdAt: "desc" },
			select: { id: true },
		});
		const incidentId =
			open?.id ??
			(await (async () => {
				const service = run.title
					? null
					: await tx.service.findUnique({
							where: { id: run.serviceId },
							select: { name: true },
						});
				return (
					await this.incidentsService.createInTx(tx, {
						title: `Scheduled check: ${run.title ?? service?.name ?? "service"}`,
						severity: "medium",
						serviceId: run.serviceId,
					})
				).id;
			})());
		const { count } = await tx.investigation.updateMany({
			where: { id: run.id, incidentId: null },
			data: { incidentId },
		});
		if (count === 0) return null;
		await tx.timelineEntry.create({
			data: {
				incidentId,
				type: TimelineEntryType.custom,
				title: `Scheduled check found: ${run.summary}`,
				source: TimelineSource.ai_worker,
				metadata: JSON.stringify({ investigationId: run.id }),
			},
		});
		return incidentId;
	}

	/** Committed-row pings per thread: a resumable stream reads the rows past what it sent (#1101 cat 12). */
	private readonly commits = new EventEmitter();

	/** Hear that a thread's record grew (`commit`) or was replaced for a rerun (`reset`). */
	onCommit(
		investigationId: string,
		fn: (what: "commit" | "reset") => void,
	): () => void {
		this.commits.on(investigationId, fn);
		return () => this.commits.off(investigationId, fn);
	}

	/** Tell a thread's streams its record changed; writers outside appendEvents call it after commit. */
	notifyCommit(
		investigationId: string,
		what: "commit" | "reset" = "commit",
	): void {
		this.commits.emit(investigationId, what);
	}

	/** Called with each batch's newly stored events, after they are stored; a failure is only logged. */
	private readonly appended: Array<
		(investigationId: string, events: CanonicalEvent[]) => Promise<void>
	> = [];

	/** Read what a run's agent wrote as it is stored, e.g. a PR URL or a plan (#1024). */
	onEventsAppended(
		fn: (investigationId: string, events: CanonicalEvent[]) => Promise<void>,
	): void {
		this.appended.push(fn);
	}

	/**
	 * Append a batch of canonical events to the durable record
	 * (`store.append`). Idempotent: each row is keyed on
	 * `(investigationId, branchId, seq)`, so a duplicate from a batch retry is a
	 * no-op (P2002 swallowed), not an error. The terminal `report` event carries no
	 * `branchId`, so it lands under the {@link INVESTIGATION_REPORT_BRANCH} sentinel.
	 *
	 * Insert strategy — SQLite's `createMany` has no `skipDuplicates` (the generated
	 * client omits it), so a per-row insert that swallows the unique violation is
	 * the idempotency path. Batches are small (≤25).
	 *
	 * @returns how many rows were newly inserted vs skipped as duplicates.
	 */
	async appendEvents(
		investigationId: string,
		events: CanonicalEvent[],
	): Promise<{ inserted: number; duplicates: number }> {
		const stored: CanonicalEvent[] = [];
		let inserted = 0;
		let duplicates = 0;
		try {
			await this.insertEach(investigationId, events, stored, (n) => {
				inserted += n.inserted;
				duplicates += n.duplicates;
			});
		} finally {
			// Rows committed before a throw still reach the streams, the idle clock and the
			// listeners: a retry sees them as duplicates and would never deliver them (#1176).
			if (inserted > 0) {
				this.notifyCommit(investigationId);
				// Stored, not derived, so a resume can read the thread's idle time cheaply (#1024).
				await this.prisma.investigation
					.updateMany({
						where: { id: investigationId },
						data: { lastActivityAt: clock.date() },
					})
					.catch(() => undefined);
			}
			if (stored.length)
				for (const fn of this.appended)
					await fn(investigationId, stored).catch((e: unknown) =>
						this.logger.warn(
							`Reading stored events of ${investigationId} failed: ${e instanceof Error ? e.message : String(e)}`,
						),
					);
		}
		return { inserted, duplicates };
	}

	private async insertEach(
		investigationId: string,
		events: CanonicalEvent[],
		stored: CanonicalEvent[],
		count: (n: { inserted: number; duplicates: number }) => void,
	): Promise<void> {
		for (const event of events) {
			const branchId =
				"branchId" in event ? event.branchId : INVESTIGATION_REPORT_BRANCH;
			const data = {
				investigationId,
				seq: event.seq,
				branchId,
				// Stored as JSON text (sqlite String / pg JSONB) and re-parsed on
				// read — mirrors the report/overlay dialect split.
				event: JSON.stringify(event),
			};
			const owed = pushOwedBy(investigationId, event);
			try {
				if (owed)
					await this.prisma.$transaction(async (tx) => {
						await owePush(tx, owed);
						await tx.investigationEvent.create({ data });
					});
				else await this.prisma.investigationEvent.create({ data });
				count({ inserted: 1, duplicates: 0 });
				stored.push(event);
			} catch (error) {
				if (
					!(
						error instanceof Prisma.PrismaClientKnownRequestError &&
						error.code === "P2002"
					)
				)
					throw error;
				count({ inserted: 0, duplicates: 1 });
			}
			// Also on a duplicate: the store retries a batch whose projection write failed (#1176).
			if (event.kind === "subagent")
				await recordSubagent(this.prisma, investigationId, event);
			else await recordLane(this.prisma, investigationId, event);
		}
	}

	/** The user stopped this thread: its agent's own wakes and PR watches end. */
	endAgentWakes(id: string): Promise<void> {
		return endAgentWakes(this.prisma, [id]);
	}

	/** Every parked PR delivery of the thread goes out again, with its same id (#1179 D21). */
	async releaseParkedPrDeliveries(id: string): Promise<number> {
		const { count } = await this.prisma.prDelivery.updateMany({
			where: { investigationId: id, state: "parked" },
			data: { state: "queued", resends: 0, retryAt: null, parkedAt: null },
		});
		return count;
	}

	/**
	 * A person's message through the composer: it releases parked PR deliveries and stamps
	 * the 7-silent-days clock. Only the send handler calls it; tree and ask messages never do (OBJ-028).
	 */
	async personSpoke(id: string): Promise<void> {
		await this.releaseParkedPrDeliveries(id);
		await this.prisma.investigation.updateMany({
			where: { id },
			data: { lastPersonMessageAt: clock.date() },
		});
	}

	/** One sub-agent's own stored steps, for a pane whose window lacks them (#1176 D16). */
	async subagentEvents(
		investigationId: string,
		sessionId: string,
	): Promise<{ events: CanonicalEvent[]; capped: boolean }> {
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId,
				event: { contains: JSON.stringify(sessionId) },
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		});
		const events: CanonicalEvent[] = [];
		for (const r of rows) {
			const parsed = CanonicalEventSchema.safeParse(
				safeParseJsonObject(r.event),
			);
			if (!parsed.success) continue;
			const e = parsed.data;
			if (!("path" in e) || !e.path.includes(sessionId)) continue;
			if (events.length >= SUBAGENT_EVENTS_MAX) return { events, capped: true };
			events.push(e);
		}
		return { events, capped: false };
	}

	/** One sub-agent the run's agent started, as its events last left it (#1025). */
	subagent(investigationId: string, sessionId: string) {
		return this.prisma.subagentSession.findUnique({
			where: { investigationId_sessionId: { investigationId, sessionId } },
		});
	}

	/** The highest stored event `seq`, -1 when none; a follow-up numbers after it (#747). */
	async lastEventSeq(investigationId: string): Promise<number> {
		const { _max } = await this.prisma.investigationEvent.aggregate({
			where: { investigationId },
			_max: { seq: true },
		});
		return _max.seq ?? -1;
	}

	/**
	 * Delete the durable canonical event record for an investigation.
	 *
	 * Called by the run at the START of a RERUN (attempt 2+ — a retry, or the rerun a
	 * reclaimed claim produces): each attempt's events are keyed on
	 * `(investigationId, branchId, seq)`, so a rerun's rows collide
	 * with the failed attempt's and get swallowed as duplicates (P2002) — leaving the
	 * durable record showing the FAILED attempt's events for a run that later completed.
	 * Clearing first gives each attempt a fresh record. Idempotent (deleteMany of zero
	 * rows is a no-op).
	 *
	 * @returns how many rows were deleted.
	 */
	async clearEvents(investigationId: string): Promise<number> {
		// A new generation in the same transaction: a reader holding the old attempt's keys reopens (#1101).
		const [{ count }] = await this.prisma.$transaction([
			this.prisma.investigationEvent.deleteMany({ where: { investigationId } }),
			this.prisma.turnInput.deleteMany({ where: { investigationId } }),
			// Keys restart at the reset, so a kept citation would name whatever the rerun writes there (#1195).
			this.prisma.messageCitation.deleteMany({
				where: { sourceThreadId: investigationId },
			}),
			this.prisma.investigation.updateMany({
				where: { id: investigationId },
				data: { eventGeneration: { increment: 1 }, eventsLost: 0 },
			}),
		]);
		this.notifyCommit(investigationId, "reset");
		if (count > 0) {
			this.logger.log(
				`Cleared ${count} durable event(s) for investigation ${investigationId} (retry)`,
			);
		}
		return count;
	}

	/** What one prompt sent the agent, redacted by the engine (#1166). */
	async recordTurnInput(
		investigationId: string,
		input: TurnInput,
	): Promise<void> {
		await this.prisma.turnInput.create({
			data: {
				id: input.id,
				investigationId,
				seq: input.seq,
				attempt: input.attempt,
				chars: input.chars,
				parts: JSON.stringify(input.parts),
			},
		});
	}

	/** One stored prompt body; null when none was recorded. */
	async turnInput(
		investigationId: string,
		inputId: string,
	): Promise<TurnInput | null> {
		const row = await this.prisma.turnInput.findFirst({
			where: { id: inputId, investigationId },
		});
		if (!row) return null;
		const parts = TurnInputPartSchema.array().safeParse(JSON.parse(row.parts));
		return {
			id: row.id,
			seq: row.seq,
			attempt: row.attempt,
			chars: row.chars,
			parts: parts.success ? (parts.data as TurnInputPart[]) : [],
		};
	}

	/** Events a run could not store; the window and the stream report the record incomplete. */
	async recordLostEvents(
		investigationId: string,
		count: number,
	): Promise<void> {
		await this.prisma.investigation.updateMany({
			where: { id: investigationId },
			data: { eventsLost: { increment: count } },
		});
		this.notifyCommit(investigationId);
	}

	/**
	 * "Always allow" on a scheduled run's ask (#1020 R33): its schedule's next runs allow the
	 * same kind and title. The ask is read from the run's own events, never from the request.
	 */
	async rememberAsk(
		investigationId: string,
		askId: string,
	): Promise<"remembered" | "unknown" | "stale"> {
		const run = await this.prisma.investigation.findUnique({
			where: { id: investigationId },
			select: { scheduleId: true, scheduleRevision: true },
		});
		const scheduleId = run?.scheduleId;
		if (!scheduleId) return "unknown";
		const ask = (await this.allEvents(investigationId)).find(
			(e) => e.kind === "permission_ask" && e.askId === askId,
		);
		// No identity: nothing stable names the operation, so it is never remembered.
		if (ask?.kind !== "permission_ask" || !ask.identity) return "unknown";
		const parsed = AllowedAskSchema.safeParse({
			kind: ask.toolKind?.slice(0, 64) ?? null,
			identity: ask.identity,
		});
		if (!parsed.success) return "unknown";
		const remembered = parsed.data;
		return this.prisma.$transaction(async (tx) => {
			const s = await tx.schedule.findUnique({
				where: { id: scheduleId },
				select: { alwaysAllow: true, revision: true },
			});
			if (!s || s.revision !== run.scheduleRevision) return "stale" as const;
			await tx.schedule.update({
				where: { id: scheduleId },
				data: { alwaysAllow: withAsk(s.alwaysAllow, remembered) },
			});
			return "remembered" as const;
		});
	}

	/** Every stored event of a run, in order. */
	async allEvents(investigationId: string): Promise<CanonicalEvent[]> {
		const all: CanonicalEvent[] = [];
		let cursor: number | undefined;
		do {
			const page = await this.getEvents(investigationId, cursor, 1000);
			all.push(...page.events);
			cursor = page.nextCursor ?? undefined;
		} while (cursor !== undefined);
		return all;
	}

	async getEvents(
		investigationId: string,
		cursor: number | undefined,
		limit: number,
	): Promise<{ events: CanonicalEvent[]; nextCursor: number | null }> {
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId,
				...(cursor !== undefined ? { seq: { gt: cursor } } : {}),
			},
			orderBy: [{ seq: "asc" }, { branchId: "asc" }],
			// One extra row detects whether the page's final seq group is complete.
			take: limit + 1,
		});

		let page = rows;
		let nextCursor: number | null = null;
		if (rows.length > limit) {
			const overflowSeq = rows[limit]?.seq;
			page = rows.filter((row) => row.seq !== overflowSeq);
			if (page.length === 0) {
				// The whole fetch is one seq group wider than the limit: return the
				// entire group rather than looping forever on the same cursor.
				page = await this.prisma.investigationEvent.findMany({
					where: { foldedBy: null, investigationId, seq: overflowSeq },
					orderBy: [{ branchId: "asc" }],
				});
			}
			nextCursor = page[page.length - 1]?.seq ?? null;
		}

		const events: CanonicalEvent[] = [];
		for (const row of page) {
			const obj = safeParseJsonObject(row.event);
			const parsed = obj ? CanonicalEventSchema.safeParse(obj) : null;
			if (parsed?.success) {
				events.push(parsed.data);
			} else {
				this.logger.warn(
					`Dropped corrupt durable event row ${row.id} for investigation ${investigationId}`,
				);
			}
		}

		return { events, nextCursor };
	}

	/**
	 * Count investigations
	 */
	async count(options?: { status?: string }): Promise<number> {
		return this.prisma.investigation.count({
			where: {
				...(options?.status && { status: options.status }),
			},
		});
	}

	/**
	 * Delete an investigation
	 */
	async delete(id: string): Promise<boolean> {
		try {
			// pr_deliveries has no FK to the thread, so its payloads (host text) go explicitly (#1185).
			await this.prisma.$transaction([
				this.prisma.prDelivery.deleteMany({ where: { investigationId: id } }),
				this.prisma.investigation.delete({ where: { id } }),
			]);
		} catch {
			return false;
		}
		await deleteRunData(getAppDataDir(), id).catch((error) =>
			this.logger.warn(
				`Could not remove files for deleted thread ${id}: ${error}`,
			),
		);
		return true;
	}
}

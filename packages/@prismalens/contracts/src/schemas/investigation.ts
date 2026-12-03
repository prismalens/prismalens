// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_IDS } from "@prismalens/config/harness";
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { AgentLoadoutReportSchema } from "./agent-setup.js";
import {
	ASK_CLOSED_OUTCOMES,
	ASK_WHYS,
	AskAnswerSchema,
	AskPermissionOptionSchema,
	AskSourceSchema,
	PERMISSION_ASK_OUTCOMES,
	PendingAskSchema,
} from "./asks.js";
import {
	DateStringSchema,
	EvidenceDirectionSchema,
	EvidenceStatusSchema,
	HypothesisStatusSchema,
	QueryBooleanSchema,
	RecommendationPrioritySchema,
	RootCauseCategorySchema,
	ToolCategorySchema,
	WorkflowStatusSchema,
} from "./common.js";
import {
	JobMessageContextSchema,
	MessageContextShape,
	QuoteSchema,
	ReferenceRefSchema,
} from "./composer.js";
import { type ContextPack, ContextPackSchema } from "./context-pack.js";
import {
	ARTIFACT_HTML_CHARS,
	KEEP_WHYS,
	MAX_ATTACHMENTS_PER_MESSAGE,
	MESSAGE_TEXT_MAX,
	REWIND_PATHS_MAX,
	SUBAGENT_STATES,
} from "./investigation-values.js";
import { OverlaySchema } from "./overlay.js";
import { PrInboundEventsSchema } from "./pr-subscription.js";
import {
	PR_DELIVERY_MODES,
	PR_SUB_END_REASONS,
} from "./pr-subscription-values.js";
import {
	FailureModeSchema,
	LimitWindowSchema,
	NextTrySchema,
	RunFailureSchema,
} from "./provider-failure.js";
import {
	PrChecksSchema,
	PrHostSchema,
	PrStatusMarkSchema,
	PrToneSchema,
} from "./pull-request.js";
import { AgentCommandsSchema } from "./references.js";
import { RunCredentialSchema, WorkInSchema } from "./repository.js";
import { RunComparisonSchema } from "./run-views.js";
import { AccessLevelSchema, AgentModeIdSchema } from "./settings.js";
import {
	INVESTIGATION_KINDS,
	LIVE_TURNS,
	RUN_END_REASONS,
	TURN_OUTCOMES,
} from "./state-semantics.js";
/**
 * Investigation, Agent Execution, and Tool Execution schemas
 */
import { ThreadStopShape } from "./thread-stops.js";
import {
	ProposalSchema,
	ProposalStateSchema,
	ThreadMessageEventShape,
	ThreadStartedShape,
} from "./thread-tree.js";

// =============================================================================
// ORDERED-EVIDENCE REPORT (ADR-0002) — no numeric confidence
// =============================================================================
// The structured investigation result. Supersedes the untyped `rawOutput` blob:
// ordered hypotheses + discrete evidence status carry certainty. Defined first so
// the persisted-result schemas below can reference it (eager z.object evaluation).

/** A line of a tool's output, or of a file in the run's workspace, that holds a recorded quote. */
export const QuoteAnchorSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("in", [
		z.object({
			in: z.literal("tool-output"),
			toolCallId: z.string(),
			line: z.number().int().min(1),
		}),
		z.object({
			in: z.literal("file"),
			path: z.string(),
			line: z.number().int().min(1),
		}),
	]),
);
export type QuoteAnchor = z.infer<typeof QuoteAnchorSchema>;

export const EvidenceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** What was observed. */
		observation: z.string().min(1),
		/** Where it came from — the exact command or origin that produced it. */
		source: z.string().min(1),
		direction: EvidenceDirectionSchema,
		status: EvidenceStatusSchema,
		/**
		 * Links a finding to the live tool call that produced it
		 * (StreamToolResult.toolCallId), so the report view can drill into the
		 * originating output (ADR-0007). Null for `inferred` evidence with no single
		 * originating call.
		 */
		toolCallId: z.string().nullable().optional(),
		/**
		 * Where this evidence came from. "tool" = a command/query the harness ran
		 * (the default and the only kind before the context pack). "context-pack" = a
		 * fact the HOST supplied (ADR-0016 §5) which the harness did not itself
		 * observe. Context-pack evidence is coerced to status "inferred" with a null
		 * toolCallId after synthesis — the model cannot promote a host fact to
		 * "verified" without re-observing it with a tool and citing that tool.
		 *
		 * NOTE: this field is a LABEL, not the trigger. The deterministic coercion
		 * keys off `source` matching the `context-pack:` prefix, because a model that
		 * simply OMITS `origin` must not thereby escape the coercion. Optional, not
		 * defaulted, so every persisted report already in the DB still parses;
		 * absent ⇒ treat as "tool".
		 */
		origin: z.enum(["tool", "context-pack"]).optional(),
		/** The agent's verbatim quote, when it recorded this through PrismaLens's tool (#930). */
		quote: z.string().optional(),
		/** Where code found `quote` (#740); null when it did not, and then it is never verified. */
		anchor: QuoteAnchorSchema.nullable().optional(),
	}),
);

export const HypothesisSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		// Ordering is by ARRAY POSITION (most → least plausible) — the single source of
		// truth, per ADR-0002's "ordered list". No numeric rank/confidence.
		statement: z.string().min(1),
		status: HypothesisStatusSchema,
		evidence: z.array(EvidenceSchema),
		/** Short id ("h1") a later hypothesis names as its parent. Optional: older reports have none and render flat. */
		id: z.string().min(1).max(64).optional(),
		/** The `id` of the hypothesis this one refines; absent on a top-level idea. */
		parentId: z.string().min(1).max(64).optional(),
	}),
);

/**
 * What the agent recorded through PrismaLens's own tool while it worked (#930):
 * evidence with the quote code resolved, and hypotheses naming evidence by id.
 */
export const RecordedEvidenceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		observation: z.string(),
		source: z.string(),
		quote: z.string(),
		direction: EvidenceDirectionSchema,
		/** The file the agent said the quote is in, as it wrote it. */
		path: z.string().optional(),
		anchor: QuoteAnchorSchema.nullable(),
		at: z.string(),
	}),
);
export type RecordedEvidence = z.infer<typeof RecordedEvidenceSchema>;

export const RecordedHypothesisSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		statement: z.string(),
		status: HypothesisStatusSchema,
		evidenceIds: z.array(z.string()),
		parentId: z.string().optional(),
		at: z.string(),
	}),
);
export type RecordedHypothesis = z.infer<typeof RecordedHypothesisSchema>;

/** A self-contained HTML page the agent published during a run (#871); drawn sandboxed, never fetched. */
export const ArtifactSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		title: z.string().min(1).max(120),
		html: z.string().min(1).max(ARTIFACT_HTML_CHARS),
		at: z.string(),
	}),
);
export type Artifact = z.infer<typeof ArtifactSchema>;

export const RecordedFindingSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		RecordedEvidenceSchema.extend({ type: z.literal("evidence") }),
		RecordedHypothesisSchema.extend({ type: z.literal("hypothesis") }),
	]),
);
export type RecordedFinding = z.infer<typeof RecordedFindingSchema>;

export const RuledOutSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		// A candidate cause never promoted to a ranked hypothesis. (A hypothesis that WAS
		// considered then disproved stays in `hypotheses` with status "refuted".)
		statement: z.string().min(1),
		why: z.string().min(1),
		/** The contradicting evidence that ruled it out (direction "contradicts"). */
		evidence: z.array(EvidenceSchema),
	}),
);

/** What was queried vs not — makes the investigation auditable (ADR-0002). */
export const CoverageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		queried: z.array(z.string()),
		notQueried: z.array(z.string()),
	}),
);

/**
 * A recommended next step (ADR-0002's "recommended next steps"). Carried inline so
 * the report delivered over the wire is self-contained; the persistence layer also
 * writes these as relational Recommendation rows.
 */
export const NextStepKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["stop-impact", "lasting", "probe"]),
);
export type NextStepKind = z.infer<typeof NextStepKindSchema>;

export const NextStepSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		title: z.string().min(1),
		detail: z.string().min(1),
		priority: RecommendationPrioritySchema.nullable().optional(),
		/** stop-impact: undo or switch off now (0 to 3); lasting: the fix that stops a recurrence (0 or 1); probe: what to check next. Absent reads as probe. */
		kind: NextStepKindSchema.optional(),
		/** One shell command the user copies and runs; nothing runs it (ADR 0001 §4). */
		command: z.string().min(1).max(2000).optional(),
		/** Up to three short facts beside the option; one states the undo, "No undo known" or "Not reversible". */
		facts: z.array(z.string().min(1).max(300)).max(3).optional(),
		/** Host-stamped: the Recommendation row this option is (#811). Absent on reports written before it, which are read-only. */
		id: z.string().uuid().optional(),
	}),
);

/**
 * The harness's last ACP `usage_update`: context in use, the window, and the
 * cumulative cost when it sends one. A run whose harness sends none has no
 * usage at all, which is not zero.
 */
export const RunUsageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		used: z.number().int().nonnegative(),
		size: z.number().int().nonnegative(),
		cost: z
			.object({ amount: z.number().nonnegative(), currency: z.string().min(1) })
			.optional(),
		at: z.string(),
	}),
);
export type RunUsage = z.infer<typeof RunUsageSchema>;

/**
 * One turn's consumption, kept apart from {@link RunUsageSchema}'s context
 * occupancy (#1101): token counts and cost exactly as the agent reported them.
 */
export const TurnUsageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		model: z.string().max(200).optional(),
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cacheReadTokens: z.number().int().nonnegative().optional(),
		cacheWriteTokens: z.number().int().nonnegative().optional(),
		thoughtTokens: z.number().int().nonnegative().optional(),
		totalTokens: z.number().int().nonnegative().optional(),
		cost: z
			.object({ amount: z.number().nonnegative(), currency: z.string().min(1) })
			.optional(),
	}),
);
export type TurnUsage = z.infer<typeof TurnUsageSchema>;

/**
 * Run-metadata: the enforcement the harness actually applied (ADR-0017 honest
 * fidelity). Deterministic — computed from (harness, mode), never LLM-authored.
 */
export const RunFidelitySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.string(),
		/** The agent's own mode id it reported (#673 w21); records from #778 carry the old access level. */
		mode: z.string(),
		fidelity: z.enum(["enforced", "cooperative", "advisory"]),
		mechanism: z.string(),
		/** The level the run asked for, and the one the reported mode is (#673 w21 ruling 2026-10-10). */
		access: AccessLevelSchema.optional(),
		ranAccess: AccessLevelSchema.optional(),
		/** An alert started the run: past reads, every ask was refused at once (#818 w5-29). */
		unattended: z.boolean().optional(),
		/** The model id the run asked the harness for; absent when the harness chose its own. */
		model: z.string().optional(),
		/** Where that id came from (#337 run e, G11). Additive; older records have none. */
		modelSource: z
			.enum(["operator", "product-default", "harness-default", "env"])
			.optional(),
		/** ACP `initialize` `agentInfo.version`; absent when the harness did not report one. */
		harnessVersion: z.string().optional(),
		/** The model `session/new` reported as selected; absent when the harness reported none (#639). */
		servedModel: z.string().optional(),
		/** The effort the harness accepted over `session/set_config_option` (R4.2); absent when none was set. */
		effort: z.string().optional(),
		/** What Settings → Agent set for the run (ADR 0006 §6, #907): names only, never env values; absent when nothing was set. */
		runtime: z
			.object({
				binaryPath: z.string().nullable(),
				configDir: z.string().nullable(),
				envNames: z.array(z.string()),
				args: z.array(z.string()),
			})
			.optional(),
	}),
);
export type RunFidelity = z.infer<typeof RunFidelitySchema>;
export type RunRuntimeNote = NonNullable<RunFidelity["runtime"]>;

/**
 * Structured culprit identification (ADR-0026 / D3).
 * Identification only — no numeric confidence or ordering.
 */
export const CulpritSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The service the root cause lives in. */
		service: z.string().nullable().default(null),
		/** Deploy/commit/change-event reference. */
		changeRef: z.string().nullable().default(null),
		/** Short failure mechanism (e.g. "connection-pool exhaustion"). */
		mechanism: z.string().nullable().default(null),
	}),
);

export const InvestigationReportSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		summary: z.string().min(1),
		rootCause: z.string().nullable(),
		rootCauseCategory: RootCauseCategorySchema.nullable(),
		/** Structured culprit sub-object (ADR-0026). All fields nullable; whole object optional. */
		culprit: CulpritSchema.nullable().optional(),
		/** Ordered most → least plausible (array order is the ordering). */
		hypotheses: z.array(HypothesisSchema),
		ruledOut: z.array(RuledOutSchema),
		coverage: CoverageSchema,
		nextSteps: z.array(NextStepSchema),
		/**
		 * Run-metadata, ADR-0017 honest fidelity — the enforcement the harness
		 * actually applied. Attached deterministically after synthesis; never
		 * LLM-generated.
		 */
		fidelity: RunFidelitySchema.nullable().optional(),
		/**
		 * Content in the input that attempted to instruct the model rather than
		 * inform it (#207). The correct response to an injection attempt is to
		 * IGNORE the instruction, CONTINUE the investigation, and RECORD it here —
		 * never to silently drop it. Absent/empty = nothing flagged.
		 *
		 * Unlike `fidelity` (deterministic, stamped post-synthesis), this one IS
		 * LLM-authored — only the model can notice an instruction attempt.
		 */
		flaggedContent: z
			.array(
				z.object({
					where: z.enum(["context-pack", "tool-output"]),
					/**
					 * The offending text, quoted and HARD-capped at 120 chars.
					 * DANGER: this is a schema-blessed channel for copying an
					 * attacker's payload verbatim into the NEXT model call (the
					 * reduce merge serializes whole branch reports). The cap is the
					 * first half of the mitigation; the sanitize-and-fence at the
					 * merge boundary (synthesize.ts `mergePrompt`) is the second.
					 * Never widen this cap.
					 */
					quote: z.string().max(120),
					/** Why it was flagged — the model's own words, not the attacker's. */
					why: z.string().max(300),
				}),
			)
			.max(10)
			.optional(),
	}),
);

const step = NextStepSchema.shape;
/** An option's optional extras that break their limits are dropped, not the whole report. */
const ModelNextStepSchema = /* @__PURE__ */ lazySchema(() =>
	NextStepSchema.omit({ id: true }).extend({
		kind: z.preprocess(
			(v) => (NextStepKindSchema.safeParse(v).success ? v : undefined),
			step.kind,
		),
		command: z.preprocess(
			(v) => (step.command.safeParse(v).success ? v : undefined),
			step.command,
		),
		facts: z.preprocess(
			(v) =>
				Array.isArray(v)
					? v
							.filter((f): f is string => typeof f === "string" && f.length > 0)
							.map((f) => f.slice(0, 300))
							.slice(0, 3)
					: undefined,
			step.facts,
		),
	}),
);

/**
 * The report as the model writes it: what the engine accepts and the transcript
 * hides, one schema for both (#673 w7-5). Host-stamped `fidelity` is omitted.
 */
/** `quote` and `anchor` come only from the recording tool, so a report the model writes drops them. */
const ModelEvidenceSchema = /* @__PURE__ */ lazySchema(() =>
	EvidenceSchema.omit({ quote: true, anchor: true }),
);

export const ModelReportSchema = /* @__PURE__ */ lazySchema(() =>
	InvestigationReportSchema.omit({
		fidelity: true,
	}).extend({
		hypotheses: z.array(
			HypothesisSchema.extend({ evidence: z.array(ModelEvidenceSchema) }),
		),
		ruledOut: z.array(
			RuledOutSchema.extend({ evidence: z.array(ModelEvidenceSchema) }),
		),
		nextSteps: z.array(ModelNextStepSchema),
	}),
);
export type ModelReport = z.infer<typeof ModelReportSchema>;

// =============================================================================
// INVESTIGATION SCHEMAS
// =============================================================================

/** One repository a run's workspace holds (#747). */
export const RunWorkspaceRepoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Folder name of a multi-repo run, or "repo" for the single layout. */
		name: z.string(),
		/** Absolute path of its worktree or clone. */
		dir: z.string(),
		sourceKind: z.enum(["folder", "url"]),
		url: z.string(),
		subPath: z.string().nullable(),
		connectionId: z.string().nullable(),
		/** Full commit sha the run saw. */
		head: z.string(),
		branch: z.string().nullable(),
		/** The source's branch the run's copy was cut from; absent on a run from before or a pinned follow-up. */
		from: z.string().optional(),
		/** Service names that link this repo. */
		services: z.array(z.string()),
		/** Which credential cloned it (#673); absent on a run from before. */
		credential: RunCredentialSchema.optional(),
	}),
);
export type RunWorkspaceRepo = z.infer<typeof RunWorkspaceRepoSchema>;

/** The checkout's state before the first turn: counts of changes only, never their contents (#1024). */
export const BorrowedCheckoutSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The working tree's top level, as the disk names it. */
		path: z.string(),
		head: z.string(),
		branch: z.string().nullable().optional(),
		dirty: z.object({
			staged: z.number().int().min(0),
			unstaged: z.number().int().min(0).nullable(),
			untracked: z.number().int().min(0),
		}),
	}),
);
export type BorrowedCheckout = z.infer<typeof BorrowedCheckoutSchema>;

/** Where a run's harness worked, recorded so a follow-up can rebuild it (#747). */
export const RunWorkspaceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/**
		 * `folder`: a plain folder's thread runs in the folder itself, with no snapshot (#1020).
		 * `in_place`: a git project's thread runs in the user's own checkout, which it never resets (#1024).
		 */
		layout: z.enum(["unmapped", "single", "multi", "folder", "in_place"]),
		cwd: z.string(),
		repos: z.array(RunWorkspaceRepoSchema),
		/** The run's MCP server name, reused by its follow-ups; absent on a run from before (#848). */
		toolsServer: z.string().optional(),
		/** Commit pairs the panel may diff, recorded at run start; absent on a run from before (#973). */
		compare: z.array(RunComparisonSchema).optional(),
		/** The user's checkout an `in_place` run borrowed, as it stood before the first turn (#1024). */
		borrowed: BorrowedCheckoutSchema.optional(),
	}),
);
export type RunWorkspace = z.infer<typeof RunWorkspaceSchema>;

export const TelemetrySourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.enum(["prometheus", "alertmanager", "loki"]),
		label: z.string(),
		url: z.string(),
		/** Needs a credential PrismaLens holds: PrismaLens reads it before the run, and the prompt gives no curl for it. */
		authenticated: z.boolean().optional(),
	}),
);
export type TelemetrySource = z.infer<typeof TelemetrySourceSchema>;

/** Why a telemetry unit was picked (#848); `selectionText` words it. */
export const PreRunSelectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		rule: z.enum([
			"tag-match",
			"untagged",
			"other-tag",
			"only-unmapped",
			"env",
		]),
		service: z.string(),
		priority: z.number().optional(),
		/** The deployment the incident names. */
		deployment: z.string().optional(),
		tagFrom: z.enum(["alert", "deploy-event"]).optional(),
		/** Env was used because every mapped connection is turned off. */
		mappedOff: z.boolean().optional(),
	}),
);
export type PreRunSelection = z.infer<typeof PreRunSelectionSchema>;

/** One telemetry source PrismaLens read before the run, or skipped (#848 ruling 2026-10-24). */
export const PreRunSourceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: TelemetrySourceSchema.shape.kind,
		label: z.string(),
		/** Where its address and credential came from: the user's env, or the entry saved in PrismaLens (#907). */
		from: z.enum(["env", "set"]),
		connectionId: z.string().optional(),
		envVar: z.string().optional(),
		credentialFrom: z.enum(["stored", "env", "none"]).optional(),
		/** The env token this stored credential overrides on the same origin. */
		overridesEnv: z.string().optional(),
		services: z.array(z.string()).optional(),
		/** The connection's deployment tag. */
		deployment: z.string().optional(),
		selector: z.string().optional(),
		selection: PreRunSelectionSchema.optional(),
		selectedBy: z.string().optional(),
		/** `found`: it answered with data for the window; `empty`: with none; `not-read`: over the limit. */
		status: z.enum(["found", "empty", "skipped", "not-read"]),
		/** Read: what it held, one line. Skipped: why, in PrismaLens's own words. */
		detail: z.string(),
		/** The file under `dir` holding what was fetched. */
		file: z.string().optional(),
		/** The start of that file, for the prompt. */
		excerpt: z.string().optional(),
		/** What the byte bound dropped (#848). */
		truncated: z.object({ dropped: z.number(), reason: z.string() }).optional(),
	}),
);
export type PreRunSource = z.infer<typeof PreRunSourceSchema>;

/** A repository the run did not check out, and why (#848). */
export const CheckoutSkippedSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		repo: z.string(),
		reason: z.string(),
		code: z.enum(["failed", "budget", "guard"]),
	}),
);
export type CheckoutSkipped = z.infer<typeof CheckoutSkippedSchema>;

/** What PrismaLens read before the run (#848): stored with the run, the source of truth a follow-up reads again. */
export const PreRunSnapshotSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		fetchedAt: z.string(),
		window: z.object({
			start: z.string(),
			end: z.string(),
			service: z.string().optional(),
		}),
		sources: z.array(PreRunSourceSchema),
		/** Kinds no connection or env serves for the incident's services. */
		notConfigured: z.array(
			z.object({ kind: z.string(), services: z.array(z.string()) }),
		),
		runbooks: z.array(
			z.object({
				title: z.string(),
				service: z.string(),
				path: z.string(),
				origin: z.enum(["repo"]),
				link: z.string().optional(),
			}),
		),
		/** Why the runbook scan did not run, when it did not. */
		runbooksSkipped: z.string().optional(),
		/** Why no telemetry was read, when the whole read did not finish. */
		telemetrySkipped: z.string().optional(),
		checkoutsSkipped: z.array(CheckoutSkippedSchema),
		/** The read copies' contents, scrubbed. */
		files: z.array(
			z.object({ name: z.string(), about: z.string(), text: z.string() }),
		),
	}),
);
export type PreRunSnapshot = z.infer<typeof PreRunSnapshotSchema>;

/** The snapshot without the files' text. */
export const PreRunSummarySchema = /* @__PURE__ */ lazySchema(() =>
	PreRunSnapshotSchema.omit({
		files: true,
	}).extend({
		files: z.array(z.object({ name: z.string(), about: z.string() })),
	}),
);
export type PreRunSummary = z.infer<typeof PreRunSummarySchema>;

/** The read copies under the session cwd; `dir` is relative to it. */
export const PreRunCopySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum(["written", "failed"]),
		dir: z.string().optional(),
		reason: z.string().optional(),
	}),
);
export type PreRunCopy = z.infer<typeof PreRunCopySchema>;

/** The run's pre-run context: stored and copied, copied only, or not there on a follow-up (#848). */
export const PreRunContextSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("state", [
		PreRunSummarySchema.extend({
			state: z.literal("ready"),
			copy: PreRunCopySchema,
		}),
		PreRunSummarySchema.extend({
			state: z.literal("not-saved"),
			saveError: z.string(),
			copy: PreRunCopySchema,
		}),
		z.object({
			state: z.literal("unavailable"),
			reason: z.string(),
			checkoutsSkipped: z.array(CheckoutSkippedSchema).optional(),
		}),
	]),
);
export type PreRunContext = z.infer<typeof PreRunContextSchema>;

const PreRunDetailSummarySchema = /* @__PURE__ */ lazySchema(() =>
	PreRunSummarySchema.extend({
		sources: z.array(PreRunSourceSchema.omit({ excerpt: true })),
	}),
);

/** A run detail's pre-run context: PreRunContext without the copy or the excerpts (#848 C16a). */
export const PreRunDetailSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("state", [
		PreRunDetailSummarySchema.extend({ state: z.literal("ready") }),
		PreRunDetailSummarySchema.extend({
			state: z.literal("not-saved"),
			saveError: z.string(),
		}),
		z.object({
			state: z.literal("unavailable"),
			reason: z.string(),
			checkoutsSkipped: z.array(CheckoutSkippedSchema).optional(),
		}),
	]),
);
export type PreRunDetail = z.infer<typeof PreRunDetailSchema>;

export const InvestigationKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(INVESTIGATION_KINDS),
);
/** What a thread is about; separate from its identity and its admission lock (#1020). */
export const THREAD_SUBJECTS = [
	"incident",
	"project",
	"service",
	"schedule",
	"none",
] as const;
export const ThreadSubjectKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(THREAD_SUBJECTS),
);
export type ThreadSubjectKind = z.infer<typeof ThreadSubjectKindSchema>;
/** The empty page a no-subject helper thread was started from (#1020). */
export const HELPER_PLACES = ["alerts", "services", "schedules"] as const;
export const HelperPlaceSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(HELPER_PLACES),
);
export type HelperPlace = z.infer<typeof HelperPlaceSchema>;
export const RunEndReasonSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(RUN_END_REASONS),
);

/** Whether the agent's prompt cache likely holds the session: known only where the registry has evidence (#1024). */
export const SESSION_CACHE_STATES = ["warm", "cold", "unknown"] as const;
export type SessionCacheState = (typeof SESSION_CACHE_STATES)[number];
export const COMPACTION_METHODS = [
	"agent_command",
	"summary",
	"agent_auto",
] as const;
export type CompactionMethod = (typeof COMPACTION_METHODS)[number];
/** How a run's session opened (#1166): new, reopened (resume or load), or a fresh one seeded. */
export const SESSION_OPENINGS = [
	"new",
	"resume",
	"load",
	"handoff",
	"summary",
	"load_broken",
	"return",
	"fork",
] as const;
export type SessionOpeningHow = (typeof SESSION_OPENINGS)[number];
/** Why a session opened (#1166). */
export const SESSION_CAUSES = [
	"first",
	"follow_up",
	"restart",
	"limit",
	"wake",
	"compact",
	"idle_compact",
	"rewind",
] as const;
export type SessionCause = (typeof SESSION_CAUSES)[number];
/** The causes a job carries; the rest the run reads from the job's own shape. */
export const RESUME_CAUSES = [
	"limit",
	"wake",
	"compact",
	"idle_compact",
	"rewind",
] as const;
export type ResumeCause = (typeof RESUME_CAUSES)[number];
export const SessionOpeningSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		how: z.enum(SESSION_OPENINGS),
		cause: z.enum(SESSION_CAUSES),
		harness: z.string(),
		/** The model in effect once the session's config was applied. */
		model: z.string().nullable(),
		/** `resume` and `load`: the model before an accepted switch. */
		modelFrom: z.string().nullable().optional(),
		/** `load`: history updates the reload replayed and dropped, and how it found their end. */
		replayed: z.number().int().nonnegative().optional(),
		replay: z.enum(["marker", "dedupe"]).optional(),
		/** `handoff` and `load_broken`: the agent before, and what the new session got. */
		from: z.string().nullable().optional(),
		carried: z.string().optional(),
		/** `return`: the last event its own session had seen; it got only what came after (#1168). */
		since: z.number().int().optional(),
		/** `return`: it got a full handoff, as its session no longer held its last prompt, or never got its seed. */
		full: z.enum(["stale", "unsent"]).optional(),
		/** `handoff`: a return whose own session could not be reopened, and why. */
		returnFailed: z.string().max(200).optional(),
		/** `fresh` or `handoff` after a rewind: the agent's own fork was abandoned, and why (#1193). */
		forkFailed: z.string().max(200).optional(),
		/** The PrismaLens set this session was given: its instructions revision and `pl-*` servers (#1180 §3.3). */
		sharedSet: z
			.object({ revision: z.string(), servers: z.array(z.string()) })
			.optional(),
	}),
);
export type SessionOpening = z.infer<typeof SessionOpeningSchema>;
export const TURN_INPUT_PART_KINDS = [
	"system",
	"text",
	"image",
	"link",
] as const;
/** One part of what PrismaLens sent the agent in one prompt, redacted (#1166). */
export const TurnInputPartSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		z.object({ type: z.literal("system"), text: z.string() }),
		z.object({ type: z.literal("text"), text: z.string() }),
		z.object({
			type: z.literal("image"),
			mimeType: z.string(),
			bytes: z.number().int().nonnegative(),
		}),
		z.object({ type: z.literal("link"), name: z.string(), uri: z.string() }),
	]),
);
export type TurnInputPart = z.infer<typeof TurnInputPartSchema>;
export const TurnInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		seq: z.number().int(),
		attempt: z.number().int().min(1),
		chars: z.number().int().nonnegative(),
		parts: z.array(TurnInputPartSchema),
	}),
);
export type TurnInput = z.infer<typeof TurnInputSchema>;
export const TurnInputQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid(), inputId: z.string().uuid() }),
);
/** What `pr_watch` waits for (#1024 spec B): checks finished, a review decision, or the merge. */
export const PR_WATCH_UNTIL = ["checks_done", "review", "merged"] as const;
export type PrWatchUntil = (typeof PR_WATCH_UNTIL)[number];
/** A watch refreshes its PR this often, and gives up after this long. */
export const PR_WATCH_EVERY_MS = 2 * 60_000;
export const PR_WATCH_FOR_MS = 12 * 60 * 60_000;

/** The wake kinds one table holds (#1024): a limit's resume, idle compaction, and surface B's. */
export const WAKE_KINDS = [
	"limit",
	"idle_compact",
	"agent",
	"pr_watch",
	"pr_status",
	"cron",
] as const;
export type WakeKind = (typeof WAKE_KINDS)[number];

/** Where a message the thread did not write itself came from (#1101 category 17 item 9). */
export const INBOUND_SOURCES = [
	"child",
	"thread",
	"schedule",
	"pr",
	"wake",
] as const;
export type InboundSource = (typeof INBOUND_SOURCES)[number];
/** waiting: kept for the agent's next turn; delivered: the agent took it; failed: it never will be. */
export const INBOUND_STATES = ["waiting", "delivered", "failed"] as const;
export type InboundState = (typeof INBOUND_STATES)[number];
/** Why a message waits or failed when no provider stop says it: the thread runs, ended, was stopped or settled, or would not reopen. */
export const INBOUND_CAUSES = [
	"busy",
	"ended",
	"stopped",
	"settled",
	"refused",
] as const;
export type InboundCause = (typeof INBOUND_CAUSES)[number];

/** A thread's session as a resume needs it (#1024): idle time, cache state, context, limit. */
export const ThreadSessionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		lastActivityAt: DateStringSchema,
		cache: z.enum(SESSION_CACHE_STATES),
		/** The context the next turn carries, from the agent's last `usage_update`. */
		contextTokens: z.number().int().nonnegative().optional(),
		/** How the session was last compacted; `none` when it never was. */
		compaction: z.enum(["agent_command", "summary", "none"]),
		/** The agent's command that compacts it, without its slash; absent when it has none. */
		compactCommand: z.string().optional(),
		/** Set while the thread's last turn ended on its agent's usage limit. */
		limit: z
			.object({
				resetsAt: DateStringSchema.nullable().optional(),
				since: DateStringSchema,
				autoResume: z.boolean(),
				/** When PrismaLens resumes it; absent when it will not. */
				nextAttemptAt: DateStringSchema.optional(),
				attempts: z.number().int().nonnegative(),
				/** A draft the user chose to send at the reset. */
				message: z.string().optional(),
				/** No time was given and every retry was spent. */
				gaveUp: z.boolean().optional(),
				/** Retries PrismaLens makes when the agent gave no reset time. */
				maxAttempts: z.number().int().positive().optional(),
				/** Which provider stop (#1101); absent: a usage limit. A blocked mode never has a timer. */
				mode: FailureModeSchema.optional(),
				/** Which usage window ran out, when the agent named it. */
				window: LimitWindowSchema.optional(),
				/** Set when no reset is known: the next attempt is a try, not a reset. */
				nextTry: NextTrySchema.optional(),
				/** The agent's name, for the dock's words. */
				agent: z.string().optional(),
			})
			.optional(),
	}),
);
export type ThreadSession = z.infer<typeof ThreadSessionSchema>;

export const InvestigationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** Null for a scheduled service check until a finding links it to an incident (#979). */
		incidentId: z.string().uuid().nullable(),
		/** A scheduled service check's subject (#979); null on an incident's run. */
		serviceId: z.string().nullable().optional(),
		scheduleId: z.string().nullable().optional(),
		/** A project thread's repository (#1020); null otherwise. */
		repositoryId: z.string().nullable().optional(),
		/** What the thread is about, derived from the ids above (#1020). */
		subject: ThreadSubjectKindSchema.optional(),
		status: WorkflowStatusSchema,
		/** A run is a thread (#673): the alert workflow, or a chat a message started. */
		kind: InvestigationKindSchema.optional().default("investigation"),
		/** The agent's own mode id PrismaLens set; null when it set none. */
		agentMode: z.string().nullable().optional(),
		/** The permission level the run asked for (#673 w21); null on a run from before. */
		accessLevel: AccessLevelSchema.nullable().optional(),
		/** Investigation: the brief's first line; chat: the message's first 120 characters. */
		title: z.string().nullable().optional(),
		/** The run left a report; a chat never does. */
		hasReport: z.boolean().optional(),
		startedAt: DateStringSchema.nullable(),
		completedAt: DateStringSchema.nullable(),
		summary: z.string().nullable(),
		rootCause: z.string().nullable(),
		rootCauseCategory: RootCauseCategorySchema.nullable(),
		/** The full ordered-evidence report (ADR-0002); supersedes the old confidence/dataQuality/rawOutput columns. */
		report: InvestigationReportSchema.nullable().optional(),
		/**
		 * App-side reduce overlay (ADR-0016 §5c) — post-report enrichment computed
		 * BESIDE the canonical report (related changes, service-graph proximity, similar
		 * incidents). Absent until computed; the engine never sees it (ADR-0011).
		 */
		overlay: OverlaySchema.nullable().optional(),
		error: z.string().nullable(),
		/** The harness and model the run started with; the report's fidelity says what actually ran (#743). */
		harness: z.string().nullable().optional(),
		model: z.string().nullable().optional(),
		/** The effort the run asked for (#673 w52); null asked for the agent's own. */
		effort: z.string().nullable().optional(),
		/** The harness's last `usage_update`; null when it has sent none (shown "not reported", never zero). */
		usage: RunUsageSchema.nullable().optional(),
		/** Set when the operator asked the run to stop, so Stopping survives a reload. */
		stopRequestedAt: DateStringSchema.nullable().optional(),
		/** Who started the thread: `manual`, an alert trigger, or `re_trigger` on a refire (#673 w59). */
		triggerType: z.string().nullable().optional(),
		/** What the live turn owes (#673 w59); null when nothing runs, or a legacy claim. */
		liveTurn: z.enum(LIVE_TURNS).nullable().optional(),
		/** How the last follow-up ended; null until one has (#673 w59). */
		lastTurnOutcome: z.enum(TURN_OUTCOMES).nullable().optional(),
		/** A failed run a restart cut off, or one its agent's usage limit ended; null otherwise. */
		endReason: RunEndReasonSchema.nullable().optional(),
		/** Idle time, cache state and limit, for a resume (#1024). */
		session: ThreadSessionSchema.optional(),
		/** The harness's own session id, kept only when it can be loaded again (#747). */
		acpSessionId: z.string().nullable().optional(),
		/** Each agent's own session in this thread and the last event it saw (#1168). */
		sessions: z
			.array(
				z.object({
					harness: z.string(),
					seenSeq: z.number().int().nullable(),
					current: z.boolean(),
					returnable: z.boolean(),
				}),
			)
			.optional(),
		workspace: RunWorkspaceSchema.nullable().optional(),
		/** A finished run whose session a follow-up message can continue. */
		resumable: z.boolean().optional(),
		/** Why a finished run cannot be continued; null when it can. */
		resumeBlockedReason: z.string().nullable().optional(),
		/** A reportless stopped or failed investigation whose session reopens to a report (R4.4, #673 w59). */
		continuable: z.boolean().optional(),
		/** That mode's name as the agent's last readiness check listed it; the id when it listed none. */
		agentModeName: z.string().nullable().optional(),
		/** Set while the agent waits on the operator's Approve or Deny (#673 w21). */
		awaitingApprovalAt: DateStringSchema.nullable().optional(),
		/** The agent's last `available_commands_update`, validated (#1024). */
		agentCommands: AgentCommandsSchema.nullable().optional(),
		/** The incident's number, on list rows: a notification names `INC-n`. */
		incidentNumber: z.number().int().nullable().optional(),
		/** Record identity origin stamp (ADR-0026). Optional, defaults to "local". */
		origin: z.string().optional().default("local"),
		/** Persisted schema version (ADR-0026). Optional, defaults to 1. */
		schemaVersion: z.number().int().optional().default(1),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
	}),
);

/** A completed report rendered as Markdown for download (#606). */
export const InvestigationReportMarkdownSchema = /* @__PURE__ */ lazySchema(
	() =>
		z.object({
			filename: z.string(),
			markdown: z.string(),
		}),
);

export const CreateInvestigationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		incidentId: z.string().uuid(),
	}),
);

// =============================================================================
// INVESTIGATION WITH RELATIONS
// =============================================================================

// Recommendation reference (minimal)
const RecommendationRefSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		title: z.string(),
		priority: z.string(),
		status: z.string(),
	}),
);

export const InvestigationWithRelationsSchema = /* @__PURE__ */ lazySchema(() =>
	InvestigationSchema.extend({
		recommendations: z.array(RecommendationRefSchema).optional(),
		/** What PrismaLens read before the run, without excerpts; null on a run from before #848. */
		preRun: PreRunDetailSchema.nullable().optional(),
	}),
);

// =============================================================================
// INVESTIGATION STATUS (includes job queue info)
// =============================================================================

export const InvestigationStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		investigation: InvestigationSchema,
		job: z
			.object({
				id: z.string(),
				state: z.string(),
				progress: z.number().min(0).max(100).nullable(),
				attemptsMade: z.number().int(),
				failedReason: z.string().nullable(),
			})
			.nullable(),
	}),
);

// =============================================================================
// INVESTIGATION QUERY SCHEMAS
// =============================================================================

export const InvestigationQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		incidentId: z.string().uuid().optional(),
		status: WorkflowStatusSchema.optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
		offset: z.coerce.number().int().min(0).default(0),
	}),
);

// =============================================================================
// TYPE EXPORTS
// =============================================================================

export type Investigation = z.infer<typeof InvestigationSchema>;
export type CreateInvestigationInput = z.infer<
	typeof CreateInvestigationSchema
>;
export type InvestigationWithRelations = z.infer<
	typeof InvestigationWithRelationsSchema
>;
export type InvestigationStatus = z.infer<typeof InvestigationStatusSchema>;
export type InvestigationQuery = z.infer<typeof InvestigationQuerySchema>;

// =============================================================================
// WORKER INPUT SCHEMAS
// =============================================================================

export const UpdateInvestigationStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		status: WorkflowStatusSchema,
		error: z.string().optional(),
		harnessThreadId: z.string().uuid().optional(),
		/** Not a uuid: OpenCode session ids are `ses_…` (#747). */
		acpSessionId: z.string().min(1).max(200).optional(),
		/** JSON {@link RunWorkspace}. */
		workspace: z.string().optional(),
	}),
);

export const CreateRecommendationInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		title: z.string(),
		description: z.string().optional(),
		priority: z.string().optional(), // 'low' | 'medium' | 'high' | 'critical'
		category: z.string().optional(),
		urgency: z.string().optional(),
		actionable: z.boolean().optional(),
		estimatedEffort: z.string().optional(),
	}),
);

export const WriteInvestigationResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		status: WorkflowStatusSchema,
		summary: z.string().optional(),
		rootCause: z.string().optional(),
		rootCauseCategory: z.string().optional(),
		/** The full ordered-evidence report (ADR-0002), persisted as Investigation.report. */
		report: InvestigationReportSchema.optional(),
		error: z.string().optional(),
		recommendations: z.array(CreateRecommendationInputSchema).optional(),
		origin: z.string().optional(),
		schemaVersion: z.number().int().optional(),
	}),
);

// =============================================================================
// CANONICAL INVESTIGATION STREAM (harness-agnostic)
// =============================================================================
// The adapter normalises each rented harness's native events into this ONE
// vocabulary (ADR-0008), superseding the LangGraph `[mode, data]` tuple stream.
// Drill-down tree: branch → node (`path`) → tool call. Slice 0 is a single
// branch; fan-out (Slice 1) varies `branchId` and reuses this shape unchanged.

/** Normalised tool-call provenance — one harness tool call (OpenSRE evidence model). */
export const StreamToolResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Tool name — same key as the originating agent_step `toolCalls[].name`. */
		name: z.string().min(1),
		toolCategory: ToolCategorySchema.nullable().optional(),
		/** Links this result to its call. Derive from ToolMessage.tool_call_id. */
		toolCallId: z.string(),
		/** The command/args that produced it (human-readable provenance). */
		source: z.string().min(1),
		/**
		 * Derive from ToolMessage.status === "error" (NOT from "on_tool_end fired" —
		 * LangGraph ToolNode has handleToolErrors=true and emits a failed tool as a
		 * normal end event with status "error"; MCP tools may return error-as-content).
		 */
		ok: z.boolean(),
		/** Failure message when !ok, for the drill-down. */
		error: z.string().nullable().optional(),
		/** Truncated/sanitised result. */
		preview: z.string(),
	}),
);

const StreamBaseShape = {
	runId: z.string().uuid(),
	/**
	 * Slice 0: a single constant branch. Fan-out (Slice 1) varies it. The UI's
	 * ordering + idempotent-upsert key is (branchId, seq) — NOT seq alone, since each
	 * branch is a separate harness run with its own counter.
	 */
	branchId: z.string().min(1),
	/**
	 * Structural nesting depth within a branch, from the harness checkpoint ns
	 * (LangGraph node names + task uuids; the `tools:` wrapper collapsed). These are
	 * NOT subagent names — see `label` for the human name. [] = branch top.
	 */
	path: z.array(z.string()),
	/** Per-branch monotonic sequence (adapter-assigned in arrival order). */
	seq: z.number().int(),
	/**
	 * Human-readable node/subagent label when resolvable (from the spawning `task`
	 * tool-call's subagent_type via run_id parentage); null at the branch top.
	 */
	label: z.string().nullable().optional(),
	/** Wall-clock emit time (adapter-stamped) for step/tool durations in the drill-down. */
	ts: z.string().datetime(),
};

/** How an operator message reaches a live run: at its next pause, or now. */
export const OperatorMessageModeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["queue", "now"]),
);
export type OperatorMessageMode = z.infer<typeof OperatorMessageModeSchema>;
export const AttachmentIdsSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(z.string().uuid()).max(MAX_ATTACHMENTS_PER_MESSAGE),
);
/** Each attachment's offset into the message text, where its chip sat (#1101); by index. */
export const AttachmentPlacesSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(z.number().int().min(0).max(4000)).max(MAX_ATTACHMENTS_PER_MESSAGE),
);

/**
 * The box's chips for one run (#673 w52): each absent field falls back to Settings,
 * and `null` asks for the agent's own default. The 1M window rides in `model` as `[1m]`.
 */
export const RunChoiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.enum(HARNESS_IDS).optional(),
		model: z.string().min(1).max(256).nullable().optional(),
		effort: z.string().min(1).max(64).nullable().optional(),
		/** The agent's own mode when no permission level maps to it; the level still sets PrismaLens's asks. */
		agentMode: AgentModeIdSchema.optional(),
		/**
		 * The permission level (#673 w21); absent, Settings, else the agent's own default. A follow-up
		 * that names one keeps it as the thread's; one that doesn't keeps the run's.
		 */
		accessLevel: AccessLevelSchema.optional(),
	}),
);
export type RunChoice = z.infer<typeof RunChoiceSchema>;

/** A file the operator attached, as the conversation shows it under its message. */
export const AttachmentRefSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		name: z.string(),
		mimeType: z.string(),
		size: z.number().int().min(0),
		/** Its offset into the message text; the agent and the transcript place it there (#1101). */
		at: z.number().int().min(0).optional(),
	}),
);
export type AttachmentRef = z.infer<typeof AttachmentRefSchema>;

/** The files a send claimed, each given the offset its id was sent with. */
export function placeAttachments<T extends { id: string }>(
	files: T[],
	ids: readonly string[] | undefined,
	at: readonly number[] | undefined,
): (T & { at?: number })[] {
	if (!ids || !at?.length) return files;
	return files.map((f) => {
		const place = at[ids.indexOf(f.id)];
		return place === undefined ? f : { ...f, at: place };
	});
}

/** `chat` asks a follow-up; `continue` takes a stopped run on to its report (R4.4). */
export const FollowUpKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["chat", "continue"]),
);
export type FollowUpKind = z.infer<typeof FollowUpKindSchema>;

/** Body of `POST /investigations/{id}/messages`. */
export const SendInvestigationMessageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Empty only with files; the route refuses a send with neither (`hasMessage`). */
		text: z.string().trim().max(MESSAGE_TEXT_MAX),
		/** Only the constant `run` branch exists until fan-out lands (#280). */
		branchId: z.string().min(1).optional(),
		mode: OperatorMessageModeSchema.default("queue"),
		/** What the message asks for; on a live run it must match the live turn (#673 w59). */
		kind: FollowUpKindSchema.optional(),
		/** Uploaded with `POST /incidents/{id}/attachments` first. */
		attachments: AttachmentIdsSchema.optional(),
		attachmentsAt: AttachmentPlacesSchema.optional(),
		/** A finished run's follow-up may go to another agent or model; absent fields keep the run's. */
		...RunChoiceSchema.shape,
		...MessageContextShape,
		/** The cold-session prompt's choice: compact with the agent's own command first (#1024). */
		compact: z.boolean().optional(),
		/** The cold-session prompt's choice: a fresh session seeded with a summary of the record (#1024). */
		fresh: z.boolean().optional(),
		/** Must match where the thread works; a thread never moves between checkout and worktree (#1024). */
		workIn: WorkInSchema.optional(),
	}),
);
export type SendInvestigationMessageInput = z.infer<
	typeof SendInvestigationMessageSchema
>;

/** Body of `POST /investigations/{id}/compact` (#1024). */
export const CompactInvestigationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		instructions: z.string().trim().max(2000).optional(),
	}),
);
export type CompactInvestigationInput = z.infer<
	typeof CompactInvestigationSchema
>;

/** Body of `PUT /investigations/{id}/auto-resume` (#1024): `message` only by the user's own action. */
export const SetAutoResumeSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		on: z.boolean(),
		message: z.string().trim().min(1).max(4000).nullable().optional(),
	}),
);
export type SetAutoResumeInput = z.infer<typeof SetAutoResumeSchema>;

/** How a finished run's follow-up reaches an agent: its own session, or a handoff to a fresh one. */
export const FollowUpRouteSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["load", "handoff", "return"]),
);
export type FollowUpRoute = z.infer<typeof FollowUpRouteSchema>;

/** Query of `GET /investigations/{id}/handoff`: the composer's chips for the follow-up. */
export const HandoffPreviewQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		harness: z.enum(HARNESS_IDS).optional(),
		model: z.string().min(1).max(256).optional(),
		effort: z.string().min(1).max(64).optional(),
		/** The send asks for the agent's own default model or effort (a chip's `null`). */
		defaultModel: QueryBooleanSchema.optional(),
		defaultEffort: QueryBooleanSchema.optional(),
	}),
);

/** What a follow-up would carry, shown before it is sent. */
export const HandoffPreviewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		route: FollowUpRouteSchema,
		harness: z.enum(HARNESS_IDS),
		/** e.g. "alert, 3 messages, report, 2 refuted hypotheses, 9 cited calls". */
		carried: z.string(),
		/** e.g. "31 tool calls (in the transcript file)"; null when nothing is left out. */
		omitted: z.string().nullable(),
		accessLevel: AccessLevelSchema.nullable(),
		/** Set when the recipient cannot take it: what is wrong, and the fix. */
		preflight: z.object({ problem: z.string(), fix: z.string() }).nullable(),
		/** Set after a restart: the last command may or may not have completed. */
		note: z.string().nullable(),
		/** A handoff to an agent that has its own session here (#1168): it starts work on reopen, or the default can't apply. */
		noReturn: z.enum(["autonomous", "default"]).nullable().optional(),
	}),
);
export type HandoffPreview = z.infer<typeof HandoffPreviewSchema>;

/** Body of `PATCH /investigations/{id}/messages/{messageId}`: a queued message's new text (#1024). */
export const EditQueuedMessageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		messageId: z.string().uuid(),
		text: z.string().trim().min(1).max(4000),
	}),
);

/** `DELETE /investigations/{id}/messages/{messageId}` (#1024). */
export const WithdrawQueuedMessageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		messageId: z.string().uuid(),
	}),
);

export const QueuedMessageChangeResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		state: z.enum(["edited", "withdrawn"]),
	}),
);

export const SendInvestigationMessageResultSchema = /* @__PURE__ */ lazySchema(
	() =>
		z.object({
			/** `resumed`: the run had finished and a follow-up reopened its session (#747). */
			state: z.enum(["queued", "sent", "resumed"]),
			/** A queued message's id: its `message_queued` and `operator_message` events carry it (#820). */
			messageId: z.string().uuid().optional(),
		}),
);
export type SendInvestigationMessageResult = z.infer<
	typeof SendInvestigationMessageResultSchema
>;

export {
	type AnswerAskInput,
	type AnswerAskResult,
	AnswerAskResultSchema,
	AnswerAskSchema,
	PERMISSION_ASK_OUTCOMES,
	type PermissionAskOutcome,
} from "./asks.js";

export const SUBAGENT_PHASES = ["started", "state", "step"] as const;
export type SubagentState = (typeof SUBAGENT_STATES)[number];
/** A sub-agent's own words are kept up to this many characters (#1025). */
export const SUBAGENT_TEXT_CAP = 200 * 1024;

/** An unanswered ask is denied after this long, so an unattended run still reaches its report (#673 w21). */
export const ASK_TIMEOUT_MS = 10 * 60 * 1000;

/** One entry of the agent's latest ACP `plan` update (#1024). */
export const PlanEntrySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		content: z.string().max(2000),
		status: z.enum(["pending", "in_progress", "completed"]),
		priority: z.enum(["high", "medium", "low"]).optional(),
	}),
);
export type PlanEntry = z.infer<typeof PlanEntrySchema>;
/** Entries kept from one plan update; an agent's own list is rarely longer. */
export const PLAN_MAX_ENTRIES = 100;
export const AgentPlanSchema = /* @__PURE__ */ lazySchema(() =>
	z.array(PlanEntrySchema).max(PLAN_MAX_ENTRIES),
);
/** UTF-8 bytes of thinking kept per turn; the rest is dropped and `truncated` says so (#1024). */
export const THOUGHT_MAX_BYTES = 16 * 1024;

/** One path of one repo (#1193): every rewind path list names the repo. */
export const RewindPathSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ repo: z.string().max(200), path: z.string().max(4096) }),
);
export type RewindPath = z.infer<typeof RewindPathSchema>;
export const RewindKeptSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		repo: z.string().max(200),
		path: z.string().max(4096),
		why: z.enum(KEEP_WHYS),
	}),
);
export type RewindKept = z.infer<typeof RewindKeptSchema>;
/** The thread's session columns a rewind cleared, or an undo replaced (#1193). */
export const PriorSessionsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		acpSessionId: z.string().nullable(),
		agentSessions: z.string().nullable(),
	}),
);
export type PriorSessions = z.infer<typeof PriorSessionsSchema>;
/** Who rewound: the user, or a thread through `pl_thread_rewind`. */
export const RewindBySchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("you") }),
		z.object({ kind: z.literal("thread"), id: z.string().uuid() }),
	]),
);
export type RewindBy = z.infer<typeof RewindBySchema>;

export const CanonicalEventSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("agent_step"),
			...StreamBaseShape,
			text: z.string(),
			/** The ACP `messageId` of the step's last message chunk: where a rewind may fork (#1193). */
			acpMessageId: z.string().max(200).optional(),
			toolCalls: z.array(
				z.object({
					/** Stable id from AIMessage tool_calls[].id; pairs with a tool_result. */
					toolCallId: z.string(),
					name: z.string().min(1),
					/** Post-unwrap args (the deepagents {input:"<json>"} wrapper removed). */
					args: z.record(z.string(), z.unknown()),
				}),
			),
		}),
		z.object({
			kind: z.literal("tool_result"),
			...StreamBaseShape,
			result: StreamToolResultSchema,
		}),
		z.object({
			kind: z.literal("branch_done"),
			...StreamBaseShape,
			/**
			 * Supervisor classification (not a harness field). The adapter maps a thrown
			 * GraphRecursionError to "budget"; genuine failures emit an `error` event.
			 */
			reason: z.enum(["submitted", "budget", "no_progress"]),
			usage: z
				.object({
					input_tokens: z.number().int().min(0).optional(),
					output_tokens: z.number().int().min(0).optional(),
				})
				.nullable()
				.optional(),
			total_cost_usd: z.number().min(0).optional(),
			modelUsage: z.record(z.string(), z.unknown()).nullable().optional(),
			num_turns: z.number().int().min(0).optional(),
			duration_ms: z.number().int().min(0).optional(),
		}),
		z.object({
			kind: z.literal("error"),
			...StreamBaseShape,
			message: z.string(),
			/** The provider stop this error was classified as (#1101); absent for any other failure. */
			failure: RunFailureSchema.optional(),
		}),
		z.object({
			/**
			 * Text the operator sent to the running session (#743). `queue` waits for
			 * the agent's next pause, `now` cancels its current step. `delivered:false`
			 * means the run ended before the message reached the agent.
			 */
			kind: z.literal("operator_message"),
			...StreamBaseShape,
			text: z.string(),
			mode: OperatorMessageModeSchema,
			delivered: z.boolean(),
			/** Only on a follow-up's first message: the repos it was rebuilt at (#747). */
			resumed: z
				.array(z.object({ name: z.string(), head: z.string() }))
				.optional(),
			/** With `resumed`: an Ask (`chat`) or on to the report (`continue`); absent before #673 walk 4. */
			followUp: FollowUpKindSchema.optional(),
			/** Files that went with the message (R4.3). */
			attachments: z.array(AttachmentRefSchema).optional(),
			quotes: z.array(QuoteSchema).optional(),
			references: z.array(ReferenceRefSchema).optional(),
			/** The `message_queued` this delivers or gives up on; absent before #820. */
			messageId: z.string().uuid().optional(),
			/** Other queued messages this one carries, as a resume after a limit does (#1024). */
			delivers: z.array(z.string().uuid()).optional(),
			/** A follow-up's first message: the agent, model and level that took it, and what a handoff carried. */
			via: z
				.object({
					harness: z.string(),
					model: z.string().nullable(),
					accessLevel: AccessLevelSchema.nullable(),
					handoff: z
						.object({
							/** The agent the run was in before; null when it named none. */
							from: z.string().nullable().optional(),
							carried: z.string(),
							omitted: z.string().nullable(),
						})
						.optional(),
					/** The session this message opened (#1166); its divider is drawn from here. */
					session: SessionOpeningSchema.optional(),
					/** PrismaLens wrote this message to resume the thread (a limit's reset, a wake): never the user's (#1193). */
					cause: z.enum(RESUME_CAUSES).optional(),
					/** PrismaLens wrote this message, not the operator: a restart cut the run off (#981). */
					restart: z
						.object({
							stoppedAt: z.string(),
							resumedAt: z.string(),
							by: z.enum(["auto", "operator"]),
						})
						.optional(),
				})
				.optional(),
		}),
		z.object({
			/**
			 * A message waits for the agent's next pause (#820): recorded when it is
			 * queued, so a reload or a restart still shows it until its `operator_message`.
			 */
			kind: z.literal("message_queued"),
			...StreamBaseShape,
			messageId: z.string().uuid(),
			text: z.string(),
			/** Earlier queued messages this one carries and replaces, as a resume line does (#1024). */
			delivers: z.array(z.string().uuid()).optional(),
			attachments: z.array(AttachmentRefSchema).optional(),
			quotes: z.array(QuoteSchema).optional(),
			references: z.array(ReferenceRefSchema).optional(),
		}),
		z.object({
			/** A queued message's text changed before the agent claimed it (#1024). */
			kind: z.literal("message_edited"),
			...StreamBaseShape,
			messageId: z.string().uuid(),
			text: z.string(),
		}),
		z.object({
			/** A queued message was taken back before the agent claimed it (#1024). */
			kind: z.literal("message_withdrawn"),
			...StreamBaseShape,
			messageId: z.string().uuid(),
		}),
		z.object({
			/** Any ask the run waits on: permission, question, input or secret (#1024). */
			kind: z.literal("ask_opened"),
			...StreamBaseShape,
			ask: PendingAskSchema,
		}),
		z.object({
			kind: z.literal("ask_closed"),
			...StreamBaseShape,
			askId: z.string().uuid(),
			outcome: z.enum(ASK_CLOSED_OUTCOMES),
			/** Never set on a `secret` ask: its value is not recorded. */
			answer: AskAnswerSchema.optional(),
		}),
		z.object({
			/**
			 * The run's session is open and configured (#1166). `carrier: "message"` means the
			 * run's first `operator_message` carries the same opening and draws its divider.
			 */
			kind: z.literal("session_opened"),
			...StreamBaseShape,
			...SessionOpeningSchema.shape,
			carrier: z.enum(["event", "message"]),
		}),
		z.object({
			/** What one session reported loading, once per session (#1180 §3.1). */
			kind: z.literal("agent_loadout"),
			...StreamBaseShape,
			...AgentLoadoutReportSchema.shape,
		}),
		z.object({
			/** One prompt PrismaLens sent (#1166); its body is stored apart, by `inputId`. */
			kind: z.literal("turn_input"),
			...StreamBaseShape,
			inputId: z.string().uuid(),
			attempt: z.number().int().min(1),
			chars: z.number().int().nonnegative(),
			partKinds: z.array(z.enum(TURN_INPUT_PART_KINDS)),
			/** false: the body could not be stored. */
			recorded: z.boolean().optional(),
		}),
		z.object({
			/** The harness answered `session/set_config_option` before the first prompt (R4.2). */
			kind: z.literal("session_config"),
			...StreamBaseShape,
			option: z.enum(["model", "effort"]),
			value: z.string(),
			accepted: z.boolean(),
		}),
		z.object({
			/** The agent called one of PrismaLens's own tools, recorded as it happened (#848). */
			kind: z.literal("harness_tool_call"),
			...StreamBaseShape,
			server: z.string(),
			name: z.string(),
			at: z.string(),
			turn: z.enum(["first", "follow-up"]),
			/** What the call carried, for replay; absent on events from before #848's framework. */
			callId: z.string().optional(),
			input: z.unknown().optional(),
			/** The input was over the cap and dropped whole, never cut (#453). */
			inputDropped: z.literal(true).optional(),
			/** The text the agent received, scrubbed and capped. */
			output: z.string().optional(),
			isError: z.boolean().optional(),
			ms: z.number().int().min(0).optional(),
			schemaHash: z.string().optional(),
			/** Reached through `pl_tools_call` (stored as `tools_call`), so replay calls it the same way. */
			via: z.literal("tools_call").optional(),
		}),
		z.object({
			/** Once at the turn's end: whether the agent connected to PrismaLens's tools, and what it called (#848). */
			kind: z.literal("harness_tools"),
			...StreamBaseShape,
			server: z.string(),
			turn: z.enum(["first", "follow-up"]),
			connected: z.boolean(),
			/** The agent's own config that also defines a `prismalens` MCP server (#1101): reported, never shadowed silently. */
			reservedBy: z.string().optional(),
			calls: z.array(
				z.object({
					name: z.string(),
					firstCalledAt: z.string(),
					count: z.number().int().min(1),
				}),
			),
		}),
		z.object({
			/** This thread started another thread (#1101 cat 10). */
			kind: z.literal("thread_started"),
			...StreamBaseShape,
			...ThreadStartedShape,
		}),
		z.object({
			/** A message between threads, on the sender's and the receiver's side. */
			kind: z.literal("thread_message"),
			...StreamBaseShape,
			...ThreadMessageEventShape,
		}),
		z.object({
			/** PrismaLens's own notice that threads this one started stopped without finishing; never their results. */
			kind: z.literal("threads_stopped"),
			...StreamBaseShape,
			stops: z.array(z.object(ThreadStopShape)).min(1),
		}),
		z.object({
			/** The agent proposed a change; nothing changes until the user applies it. */
			kind: z.literal("action_proposed"),
			...StreamBaseShape,
			proposal: ProposalSchema,
		}),
		z.object({
			kind: z.literal("action_resolved"),
			...StreamBaseShape,
			proposalId: z.string(),
			state: ProposalStateSchema,
		}),
		z.object({
			/** The agent published a self-contained HTML page through PrismaLens's tool (#871). */
			kind: z.literal("artifact_published"),
			...StreamBaseShape,
			artifact: ArtifactSchema,
		}),
		z.object({
			/** The agent recorded evidence or a hypothesis through PrismaLens's tool (#930). */
			kind: z.literal("finding_recorded"),
			...StreamBaseShape,
			finding: RecordedFindingSchema,
		}),
		z.object({
			/** The agent asked before a tool call; the run waits on the operator (#673 w21). */
			kind: z.literal("permission_ask"),
			...StreamBaseShape,
			askId: z.string().uuid(),
			title: z.string(),
			/** The command, or the path, the call names; null when it names neither. */
			detail: z.string().nullable(),
			toolKind: z.string().nullable(),
			/** Absent: the ask waits until it is answered or the turn ends (#1334). */
			expiresAt: z.string().datetime().optional(),
			/** The run's wall clock ends before ASK_TIMEOUT_MS would: the ask lapses sooner (#673 w21). */
			clamped: z.boolean().optional(),
			/** The tool call the ask is about, when the agent named one (#820). */
			toolCallId: z.string().optional(),
			/** The call's input as JSON when it names no command or path, e.g. an MCP tool (#820). */
			input: z.string().optional(),
			/** The MCP server the tool comes from, when the agent says (#820). */
			server: z.string().optional(),
			/** A hash of what the call would do, for Always allow; absent when nothing stable names it (#1020). */
			identity: z.string().optional(),
			/** The answers the agent offered (ACP), so the dock offers Always only when it can (#1101 cat 8). */
			options: z.array(AskPermissionOptionSchema).max(8).optional(),
			/** Why the run asked instead of answering by its level (#1193). */
			why: z.enum(ASK_WHYS).optional(),
			/** Who asked: absent is the main agent; a sub-agent's ask names its session (#1025). */
			source: AskSourceSchema.optional(),
		}),
		z.object({
			/**
			 * A sub-agent the agent started in its own session (#1025): `started` once, then
			 * its `state` and each `step`. Its own steps carry `path: [sessionId]`.
			 */
			kind: z.literal("subagent"),
			...StreamBaseShape,
			sessionId: z.string().min(1).max(200),
			phase: z.enum(SUBAGENT_PHASES),
			title: z.string().max(200).optional(),
			task: z.string().max(4000).optional(),
			state: z.enum(SUBAGENT_STATES).optional(),
			/** One line on what it does now: the tool it called. */
			step: z.string().max(300).optional(),
			/** The agent lets the client stop this sub-agent (ACP `capabilities.cancel`). */
			canCancel: z.boolean().optional(),
			/** The sub-agent's text reached the 200 KB cap; later text is not kept. */
			textCapped: z.literal(true).optional(),
		}),
		z.object({
			kind: z.literal("permission_answer"),
			...StreamBaseShape,
			askId: z.string().uuid(),
			outcome: z.enum(PERMISSION_ASK_OUTCOMES),
			/** On an ask the level answered, which never showed a card: what it was. */
			title: z.string().optional(),
			toolKind: z.string().nullable().optional(),
		}),
		z.object({
			/** The session was compacted: by its agent's command, a fresh summary, or the agent itself (#1024). */
			kind: z.literal("compaction"),
			...StreamBaseShape,
			phase: z.enum(["started", "completed", "failed"]),
			method: z.enum(COMPACTION_METHODS),
			/** Context tokens before and after, when the agent reported them. */
			before: z.number().int().nonnegative().optional(),
			after: z.number().int().nonnegative().optional(),
			instructions: z.string().optional(),
			/** `summary` only: the summary the fresh session was seeded with (#1166). */
			summary: z.string().optional(),
			/** The instructions revision the compacted session's system prompt now holds (#1180 §3.3). */
			sharedRevision: z.string().optional(),
		}),
		z.object({
			/** The agent's account ran out of usage (#1024). */
			kind: z.literal("usage_limit"),
			...StreamBaseShape,
			agent: z.string(),
			text: z.string(),
			resetsAt: z.string().datetime().nullable().optional(),
			/** A usage limit, a rate limit or a busy provider (#1101); absent on older records: a usage limit. */
			mode: FailureModeSchema.optional(),
			window: LimitWindowSchema.optional(),
			/** The agent's own words when `text` holds the plain line (#1101). */
			raw: z.string().max(500).optional(),
		}),
		z.object({
			/** The provider account stopped the agent (#1101): out of credit, a rejected key or a spend cap. */
			kind: z.literal("provider_blocked"),
			...StreamBaseShape,
			agent: z.string(),
			mode: z.enum(["out_of_credit", "key_rejected", "spend_cap"]),
			text: z.string(),
			raw: z.string().max(500).optional(),
		}),
		z.object({
			/** A short provider wait the turn sat out itself, then sent again (#1101). */
			kind: z.literal("provider_retry"),
			...StreamBaseShape,
			mode: z.enum(["rate_limited", "overloaded"]),
			/** The try this wait leads to, the first counted. */
			attempt: z.number().int().min(2),
			maxAttempts: z.number().int().min(2),
			/** waiting (absent on older records): `at` is the next try; succeeded: try `attempt` went through at `at`. */
			phase: z.enum(["waiting", "succeeded"]).optional(),
			at: z.string().datetime(),
			/** The message whose provider call this is, when it has an id: the row the retry belongs to. */
			messageId: z.string().optional(),
		}),
		z.object({
			/**
			 * A message from a child, another thread or a schedule (#1101 category 17 item 9):
			 * one event per state, all with its `messageId` and `arrivedAt`, folded into one row.
			 */
			kind: z.literal("message_inbound"),
			...StreamBaseShape,
			messageId: z.string().min(1).max(200),
			source: z.enum(INBOUND_SOURCES),
			state: z.enum(INBOUND_STATES),
			arrivedAt: z.string().datetime(),
			from: z
				.object({
					id: z.string().optional(),
					name: z.string().max(200),
					link: z.string().max(500).optional(),
				})
				.optional(),
			/** The message, cut to 500 characters. */
			text: z.string().max(500),
			/** The provider stop it waits out or failed on, named by `failureLine`. */
			failure: RunFailureSchema.pick({ mode: true, window: true }).optional(),
			cause: z.enum(INBOUND_CAUSES).optional(),
			/** Delivered only inside a later fire that replaced it: that fire's `messageId` and arrival. */
			mergedInto: z.string().min(1).max(200).optional(),
			mergedAt: z.string().datetime().optional(),
			/** The row's plain line, from `inboundLine`. */
			line: z.string().max(300),
			/** A PR bundle's items by id, kind and author; never host text (#1179). */
			prEvents: PrInboundEventsSchema.optional(),
		}),
		z.object({
			/** The agent's turn on these messages ended; their delivery is real (#1179). */
			kind: z.literal("message_received"),
			...StreamBaseShape,
			/** Empty only on a receipt that records `sharedRevision` alone. */
			messageIds: z.array(z.string().uuid()).max(50),
			/** The set's instructions revision this turn delivered (#1180 §3.3). */
			sharedRevision: z.string().optional(),
		}),
		z.object({
			/** A PR subscription began, changed or ended (#1179). */
			kind: z.literal("pr_subscription"),
			...StreamBaseShape,
			subscriptionId: z.string().max(200),
			prId: z.string().max(200),
			pr: z.string().max(300),
			url: z.string().url().max(2000),
			host: PrHostSchema.optional(),
			phase: z.enum(["started", "changed", "ended"]),
			by: z.enum(["agent", "user", "auto", "system"]),
			summary: z.string().max(300),
			delivery: z.enum(PR_DELIVERY_MODES),
			reason: z.enum(PR_SUB_END_REASONS).optional(),
			withdrawn: z.number().int().min(0).optional(),
			alreadySent: z.number().int().min(0).optional(),
			/** Deliveries held after failed sends (D21). */
			parked: z.number().int().min(0).optional(),
		}),
		z.object({
			/** PrismaLens stopped while the run was in flight (#981, #1101). */
			kind: z.literal("run_interrupted"),
			...StreamBaseShape,
			reason: z.enum(["restart"]),
		}),
		z.object({
			/**
			 * A usage window as the agent reported it (#1101): how much is used and when it
			 * resets. Claude Code alone reports these over ACP today; others report none.
			 */
			kind: z.literal("agent_quota"),
			...StreamBaseShape,
			window: LimitWindowSchema.optional(),
			/** The agent's own name for the window, such as `five_hour` or `seven_day_opus`. */
			type: z.string().max(100).optional(),
			usedPercent: z.number().min(0).max(100).optional(),
			resetsAt: z.string().datetime().optional(),
			/** The agent's word for the window's state: `allowed`, `allowed_warning`, `rejected`. */
			status: z.string().max(100).optional(),
			/** The account the run's last `_auth/status_update` named: its email, else its label (#1180). */
			account: z.string().max(320).optional(),
		}),
		z.object({
			/**
			 * The agent sent what this host does not know (#1101 protocol.drift): a newer protocol
			 * version, or an update kind; the run goes on and the thread shows it as a plain row.
			 */
			kind: z.literal("agent_drift"),
			...StreamBaseShape,
			protocol: z
				.object({ agent: z.number().int(), host: z.number().int() })
				.optional(),
			/** The update kind the host does not know. */
			update: z.string().max(100).optional(),
			/** Any words the unknown update carried. */
			text: z.string().max(4000).optional(),
		}),
		z.object({
			/** What one turn consumed, as the agent reported it (#1101); a field it did not report is absent, never zero. */
			kind: z.literal("turn_usage"),
			...StreamBaseShape,
			usage: TurnUsageSchema,
		}),
		z.object({
			/** The agent asked to be woken (`wakeup_schedule`, #1024 spec B): when, and the reason it will hear. */
			kind: z.literal("wake_scheduled"),
			...StreamBaseShape,
			wakeKind: z.enum(["agent"]),
			at: z.string().datetime(),
			reason: z.string().max(500),
			/** It replaced the thread's earlier agent wake. */
			replaced: z.literal(true).optional(),
		}),
		z.object({
			/** The agent watches a pull request until a condition holds (`pr_watch`, #1024 spec B). */
			kind: z.literal("pr_watch"),
			...StreamBaseShape,
			prId: z.string().min(1).max(200),
			/** `owner/repo#12`, as the thread's PR list names it. */
			pr: z.string().max(300),
			until: z.enum(PR_WATCH_UNTIL),
			/** started; met (the thread is woken); stopped by `pr_unwatch`; expired after 12 hours. */
			phase: z.enum(["started", "met", "stopped", "expired"]),
			/** What the PR showed when it ended, one line. */
			state: z.string().max(300).optional(),
		}),
		z.object({
			/** PrismaLens will wake the thread: `at` null with `gaveUp` when it stopped retrying (#1024). */
			kind: z.literal("resume_scheduled"),
			...StreamBaseShape,
			at: z.string().datetime().nullable(),
			wakeKind: z.enum(WAKE_KINDS),
			attempt: z.number().int().min(1).optional(),
			gaveUp: z.literal(true).optional(),
			/** The provider stop it waits out (#1101); absent on older records: a usage limit. */
			mode: FailureModeSchema.optional(),
			maxAttempts: z.number().int().min(1).optional(),
			/** Set when no reset is known: `at` is a next try, never a reset (#1101). */
			nextTry: NextTrySchema.optional(),
		}),
		z.object({
			/** A wake took the thread up again (#1024). */
			kind: z.literal("resumed"),
			...StreamBaseShape,
			reason: z.enum(["limit_reset", "idle_compact", "wake"]),
		}),
		z.object({
			/** The agent's plan replaced whole, as ACP sends it (#1024). */
			kind: z.literal("plan"),
			...StreamBaseShape,
			entries: AgentPlanSchema,
		}),
		z.object({
			/** The agent's thinking since its last step, bounded per turn (#1024). */
			kind: z.literal("thought"),
			...StreamBaseShape,
			text: z.string().max(THOUGHT_MAX_BYTES),
			truncated: z.literal(true).optional(),
		}),
		z.object({
			/**
			 * What changed on a watched PR, one line per change (#1024 surface F).
			 * `delivered` went to the agent; `noted` rode no turn; `ended` closed the watch.
			 */
			kind: z.literal("pr_status"),
			...StreamBaseShape,
			prId: z.string().min(1).max(200),
			/** `owner/repo#12`, as the thread's PR list names it. */
			pr: z.string().max(300),
			lines: z.array(z.string().max(600)).max(50),
			phase: z.enum(["delivered", "noted", "ended"]),
			/** The PR's tone after the change, so the line wears the panel's mark (#1101). */
			tone: PrToneSchema.optional() /** The host kind, so the line names it in that host's terms (#1122); older records carry none. */,
			host: PrHostSchema.optional(),
			/** The PR's checks after the change, for the line's fraction; older records carry none. */
			checks: PrChecksSchema.optional(),
			/** `lines` as marks, index for index; older records and summary lines carry none. */
			marks: z.array(PrStatusMarkSchema.nullable()).max(50).optional(),
			/** A comment the line is about, e.g. the reply a person posted from the panel. */
			link: z.string().url().max(2000).optional(),
		}),
		z.object({
			/** Settling ended the thread's wakes, watches, cron jobs or children (#1024 surface F). */
			kind: z.literal("jobs_ended"),
			...StreamBaseShape,
			text: z.string().max(500),
		}),
		z.object({
			/** Automatic updates stopped until a person acts (#1024 surface F). */
			kind: z.literal("auto_paused"),
			...StreamBaseShape,
			reason: z.enum(["ceiling", "loop_guard"]),
			prId: z.string().max(200).optional(),
			text: z.string().max(500),
		}),
		z.object({
			/** PrismaLens linked a pull request to the thread (#1024). */
			kind: z.literal("pull_request_linked"),
			...StreamBaseShape,
			prId: z.string(),
			url: z.string(),
			source: z.enum(["agent", "branch", "user"]),
		}),
		z.object({
			/** The user or a thread edited a sent message: later turns fold, files go back (#1193). */
			kind: z.literal("thread_rewound"),
			...StreamBaseShape,
			rewindId: z.string().uuid(),
			fromSeq: z.number().int(),
			/** The turns it folded, for the fold row. */
			turns: z.number().int().nonnegative().optional(),
			messageOrdinal: z.number().int(),
			throughOrdinal: z.number().int(),
			/** repo -> the operation id under `refs/pl/op/` in that repo's store. */
			journals: z.record(z.string(), z.string().uuid()),
			reverted: z.array(RewindPathSchema).max(REWIND_PATHS_MAX),
			kept: z.array(RewindKeptSchema).max(REWIND_PATHS_MAX),
			priorSessions: PriorSessionsSchema,
			session: z.enum(["fork", "replay", "new"]),
			by: RewindBySchema,
		}),
		z.object({
			/** A rewind was undone: its turns, files and sessions came back (#1193). */
			kind: z.literal("rewind_undone"),
			...StreamBaseShape,
			rewindId: z.string().uuid(),
			journals: z.record(z.string(), z.string().uuid()),
			restored: z.array(RewindPathSchema).max(REWIND_PATHS_MAX),
			kept: z.array(RewindKeptSchema).max(REWIND_PATHS_MAX),
			replacedSessions: PriorSessionsSchema,
		}),
		z.object({
			/** A rewind, undo or restore stopped part-way at a restart; only files may have changed (#1193). */
			kind: z.literal("rewind_interrupted"),
			...StreamBaseShape,
			op: z.string().uuid(),
			repo: z.string(),
			opKind: z.enum(["rewind", "undo", "restore"]),
			rewindId: z.string().uuid().nullable(),
			backup: z.string(),
			receipt: z.string().nullable(),
			written: z.array(RewindPathSchema).max(REWIND_PATHS_MAX),
		}),
		z.object({
			/** The user restored an interrupted operation's backup (#1193). */
			kind: z.literal("rewind_restored"),
			...StreamBaseShape,
			op: z.string().uuid(),
			of: z.string().uuid(),
			journals: z.record(z.string(), z.string().uuid()),
			restored: z.array(RewindPathSchema).max(REWIND_PATHS_MAX),
			kept: z.array(RewindKeptSchema).max(REWIND_PATHS_MAX),
		}),
		z.object({
			kind: z.literal("report"),
			runId: z.string().uuid(),
			seq: z.number().int(),
			ts: z.string().datetime(),
			report: InvestigationReportSchema,
		}),
	]),
);

// ---- TYPE EXPORTS (ordered-evidence + canonical stream) ----
export type Evidence = z.infer<typeof EvidenceSchema>;
export type InvestigationReportMarkdown = z.infer<
	typeof InvestigationReportMarkdownSchema
>;
export type Hypothesis = z.infer<typeof HypothesisSchema>;
export type RuledOut = z.infer<typeof RuledOutSchema>;
export type Coverage = z.infer<typeof CoverageSchema>;
export type NextStep = z.infer<typeof NextStepSchema>;
export type Culprit = z.infer<typeof CulpritSchema>;
export type InvestigationReport = z.infer<typeof InvestigationReportSchema>;
export type StreamToolResult = z.infer<typeof StreamToolResultSchema>;
export type CanonicalEvent = z.infer<typeof CanonicalEventSchema>;

export interface RecordedFindings {
	evidence: RecordedEvidence[];
	hypotheses: RecordedHypothesis[];
}

/** The internal bulk-append body — a batch of raw events, each validated per-item. */
export const AppendInvestigationEventsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		events: z.array(z.unknown()),
	}),
);
export type AppendInvestigationEventsInput = z.infer<
	typeof AppendInvestigationEventsSchema
>;

/** The internal bulk-append result — how many rows were accepted vs dropped. */
export const AppendInvestigationEventsResultSchema = /* @__PURE__ */ lazySchema(
	() =>
		z.object({
			accepted: z.number().int(),
			dropped: z.number().int(),
		}),
);
export type AppendInvestigationEventsResult = z.infer<
	typeof AppendInvestigationEventsResultSchema
>;

/**
 * Query for the public replay/history endpoint — paginate by a `seq` cursor
 * (exclusive: rows with `seq > cursor`). Combined with the `:id` path param.
 */
export const GetInvestigationEventsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** Exclusive `seq` cursor; omit for the first page. */
		cursor: z.coerce.number().int().min(0).optional(),
		limit: z.coerce.number().int().min(1).max(200).default(100),
	}),
);
export type GetInvestigationEventsInput = z.infer<
	typeof GetInvestigationEventsSchema
>;

/**
 * A page of durable canonical events (parsed back through the schema on the way
 * OUT). `nextCursor` is the `seq` to pass as the next query's `cursor`, or null at
 * the end of the record.
 */
export const InvestigationEventsPageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		events: z.array(CanonicalEventSchema),
		nextCursor: z.number().int().nullable(),
	}),
);
export type InvestigationEventsPage = z.infer<
	typeof InvestigationEventsPageSchema
>;

// ENGINE INVESTIGATION INPUTS (ADR-0008) — the seed alert + telemetry surfaces

/** A firing alert, normalised from the Alertmanager v2 API. */
export const FiringAlertSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		alertname: z.string(),
		severity: z.string().nullable(),
		labels: z.record(z.string(), z.string()),
		annotations: z.record(z.string(), z.string()),
		startsAt: z.string().nullable(),
	}),
);
export type FiringAlert = z.infer<typeof FiringAlertSchema>;

/** Read-only telemetry + app endpoints the harness may query. */
export const TelemetryEndpointsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Every connected source (#848). The two single-URL fields below are the shim older callers read. */
		sources: z.array(TelemetrySourceSchema).optional(),
		prometheusUrl: z.string().optional(),
		alertmanagerUrl: z.string().optional(),
		apiUrl: z.string().optional(),
	}),
);
export type TelemetryEndpoints = z.infer<typeof TelemetryEndpointsSchema>;

/** The sources list, with a context that only has the old `prometheusUrl` / `alertmanagerUrl` read into it. */
export function telemetrySources(t?: TelemetryEndpoints): TelemetrySource[] {
	const out = [...(t?.sources ?? [])];
	const legacy = [
		["prometheus", t?.prometheusUrl],
		["alertmanager", t?.alertmanagerUrl],
	] as const;
	for (const [kind, url] of legacy)
		if (url && !out.some((s) => s.kind === kind && s.url === url))
			out.push({ kind, label: kind, url });
	return out;
}

// =============================================================================
// ENGINE INVESTIGATION CONTEXT (ADR-0015) — the host-assembled input contract
// =============================================================================
// The ONE domain payload the Tier-1 supervisor consumes (ADR-0016). An incident-
// shaped SUPERSET: a single-alert CLI run is the DEGENERATE case (one alert), NOT
// context-free — it still carries the repo/service/telemetry/logs the host knows
// from `prismalens.config.yaml`. These are engine-local PROJECTIONS: deliberately
// lifecycle-field-free (no id/number/status/assignee/MTTx) and NOT the DB
// Alert/Incident/Service schemas (ADR-0011 keeps the engine db-clean).

/** Incident meta for framing — no lifecycle fields. */
export const IncidentContextSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		title: z.string().optional(),
		description: z.string().optional(),
		severity: z.string().optional(),
		startedAt: z.string().optional(),
	}),
);
export type IncidentContext = z.infer<typeof IncidentContextSchema>;

/** The affected service projection — identity + a blast-radius seed. */
export const ServiceContextSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string().min(1),
		tier: z.string().optional(),
		/** owner/name slug or a local path — where the harness reads the code. */
		repo: z.string().optional(),
		/** Direct dependency names (blast-radius seed for a future reduce overlay). */
		dependsOn: z.array(z.string()).optional(),
		/** The operator's investigation notes for this service, fenced into the brief (#673). */
		notes: z.string().optional(),
	}),
);
export type ServiceContext = z.infer<typeof ServiceContextSchema>;

/** A read-only log-query system the harness may curl (Loki, Elasticsearch, …). */
export const LogSystemContextSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.string().optional(),
		url: z.string().optional(),
	}),
);
export type LogSystemContext = z.infer<typeof LogSystemContextSchema>;

/**
 * A prior investigation summary — an episodic-memory seed (top-N similar past).
 *
 * Superseded by `contextPack.priorIncidents`. The host->engine contract may rename
 * or drop a field while both sides ship in one bundle; it is extend-only again once
 * they are versioned separately (#916 - agent-host package).
 */
export const PriorInvestigationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		incidentTitle: z.string().optional(),
		summary: z.string().optional(),
		rootCause: z.string().optional(),
	}),
);
export type PriorInvestigation = z.infer<typeof PriorInvestigationSchema>;

/**
 * The host-assembled investigation context (ADR-0015). `alerts` (≥1) + `telemetry`
 * are the always-present core; the rest are optional enrichments a richer host (the
 * app/cloud) supplies, and the context-pack (ADR-0016 §5) rides on. A later
 * per-alert fan-out needs no change here — the context is already 1..N.
 */
export const InvestigationContextSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			/** ≥1 firing alert, unless `mode` is `service-check`. A single-alert run is the degenerate case, not empty. */
			alerts: z.array(FiringAlertSchema),
			/**
			 * A scheduled check of a service has no alert; the prompt frames it from `check` (#979).
			 * A project, service or no-subject thread is a coding chat framed from `thread` (#1020).
			 */
			mode: z.enum(["service-check", "project-chat"]).optional(),
			thread: z
				.object({
					subject: z.enum(["project", "service", "none"]),
					/** The project's or service's name; absent on a no-subject thread. */
					name: z.string().optional(),
					/** A no-subject helper's page; the prompt describes it in fixed words, no page data. */
					place: HelperPlaceSchema.optional(),
				})
				.optional(),
			check: z
				.object({
					brief: z.string().optional(),
					/** The runbook path the schedule names, if any. */
					runbook: z.string().nullable().optional(),
					/** A project schedule's project name, in the service's place (#1020). */
					project: z.string().optional(),
				})
				.optional(),
			/** Read-only telemetry surfaces, only when the host has them configured (ADR 0002 §2). */
			telemetry: TelemetryEndpointsSchema.optional(),
			incident: IncidentContextSchema.optional(),
			service: ServiceContextSchema.optional(),
			/** Repo slugs in play (owner/name); the harness cwd is the primary one. */
			repos: z.array(z.string()).optional(),
			logs: LogSystemContextSchema.optional(),
			priorInvestigations: z.array(PriorInvestigationSchema).optional(),
			/**
			 * Host-assembled facts the harness cannot reach by iterating (ADR-0016 §5).
			 * Absent on the CLI/degenerate path and on any host that could not assemble
			 * one — the engine renders nothing and behaves exactly as before.
			 */
			contextPack: ContextPackSchema.optional(),
			/** The pre-run fetch; a follow-up reads its run's saved one again (#848 ruling 2026-10-24). */
			preRun: PreRunContextSchema.optional(),
			/** Several repos, each at its absolute `path` (#747, #918). */
			workspace: z
				.object({
					repos: z.array(
						z.object({
							path: z.string(),
							services: z.array(z.string()),
							subPath: z.string().nullable(),
							head: z.string(),
						}),
					),
				})
				.optional(),
		})
		.refine((c) => c.mode !== undefined || c.alerts.length > 0, {
			message: "at least one firing alert is required",
			path: ["alerts"],
		}),
);
export type InvestigationContext = z.infer<typeof InvestigationContextSchema>;

/** Optional enrichments applied when assembling an InvestigationContext. */
export interface InvestigationContextExtras {
	incident?: IncidentContext;
	service?: ServiceContext;
	repos?: string[];
	logs?: LogSystemContext;
	priorInvestigations?: PriorInvestigation[];
	contextPack?: ContextPack;
}

/**
 * Build an InvestigationContext from N correlated firing alerts belonging to ONE
 * incident.
 *
 * `alerts` has always been `.min(1)` rather than exactly-one, but until now the
 * only builder was {@link singleAlertContext}, which hardcodes a single-element
 * array — a storm was expressible in the contract and not constructible in code.
 * Scenarios whose entire discrimination axis is grouping a storm into one
 * incident (sreforge#65) could not be driven at all.
 *
 * The app still assembles its context from DB rows. This is the collapse for
 * hosts holding alerts in memory (the CLI, the eval harness), and it is where the
 * "alerts → context" shape now lives once (ADR-0015 §2).
 */
export function correlatedAlertsContext(
	alerts: readonly FiringAlert[],
	telemetry: TelemetryEndpoints | undefined,
	extras: InvestigationContextExtras = {},
): InvestigationContext {
	// The schema's `.min(1)` would reject this downstream; throwing here names the
	// actual mistake instead of surfacing it as a validation error far from source.
	if (alerts.length === 0) {
		throw new Error(
			"correlatedAlertsContext: at least one firing alert is required",
		);
	}
	return {
		alerts: [...alerts],
		...(telemetry ? { telemetry } : {}),
		...(extras.incident ? { incident: extras.incident } : {}),
		...(extras.service ? { service: extras.service } : {}),
		...(extras.repos ? { repos: extras.repos } : {}),
		...(extras.logs ? { logs: extras.logs } : {}),
		...(extras.priorInvestigations
			? { priorInvestigations: extras.priorInvestigations }
			: {}),
		...(extras.contextPack ? { contextPack: extras.contextPack } : {}),
	};
}

/** A scheduled check of one service: no alert, the schedule's brief and runbook instead (#979). */
export function serviceCheckContext(
	/** Null on a project's or a no-code schedule's check (#1020). */
	service: ServiceContext | null,
	check: { brief?: string; runbook?: string | null; project?: string },
	extras: Omit<InvestigationContextExtras, "service"> & {
		telemetry?: TelemetryEndpoints;
	} = {},
): InvestigationContext {
	return {
		mode: "service-check",
		alerts: [],
		check,
		...(service ? { service } : {}),
		...(extras.telemetry ? { telemetry: extras.telemetry } : {}),
		...(extras.repos ? { repos: extras.repos } : {}),
		...(extras.logs ? { logs: extras.logs } : {}),
		...(extras.contextPack ? { contextPack: extras.contextPack } : {}),
	};
}

/** A project, service or no-subject thread: a coding chat with no alert, never a made-up one (#1020). */
export function threadChatContext(
	thread: {
		subject: "project" | "service" | "none";
		name?: string;
		place?: HelperPlace;
	},
	extras: Pick<InvestigationContextExtras, "contextPack"> & {
		telemetry?: TelemetryEndpoints;
		service?: ServiceContext;
	} = {},
): InvestigationContext {
	return {
		mode: "project-chat",
		alerts: [],
		thread,
		...(extras.service ? { service: extras.service } : {}),
		...(extras.telemetry ? { telemetry: extras.telemetry } : {}),
		...(extras.contextPack ? { contextPack: extras.contextPack } : {}),
	};
}

/**
 * Build an InvestigationContext from ONE firing alert — the degenerate/CLI path
 * (ADR-0012: the CLI is single-alert; incidents are an app/cloud feature).
 */
export function singleAlertContext(
	alert: FiringAlert,
	telemetry: TelemetryEndpoints | undefined,
	extras: InvestigationContextExtras = {},
): InvestigationContext {
	return correlatedAlertsContext([alert], telemetry, extras);
}

// =============================================================================
// INVESTIGATION QUEUE JOB DATA SCHEMAS
// =============================================================================

/** An attachment as a job carries it: a path the run reads, never the bytes (R4.3). */
export const JobAttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	AttachmentRefSchema.extend({
		path: z.string(),
	}),
);
export type JobAttachment = z.infer<typeof JobAttachmentSchema>;

/** The schedule values a scheduled run was admitted with; it never reads them live (#979, adversary OBJ-003). */
export const ScheduledRunSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		scheduleId: z.string(),
		revision: z.number().int(),
		/** What the schedule is about (#1020); absent on a job from before, which is a service's. */
		subject: z.enum(["service", "project", "none"]).optional(),
		/** Null on a project's or a no-code schedule's run. */
		serviceId: z.string().nullable(),
		serviceName: z.string(),
		/** The project a project schedule runs on, and its name. */
		repositoryId: z.string().nullable().optional(),
		projectName: z.string().nullable().optional(),
		/** Asks answered "Always allow" before this run was admitted; matched exactly (#1020). */
		alwaysAllow: z
			.array(z.object({ kind: z.string().nullable(), identity: z.string() }))
			.optional(),
		serviceNotes: z.string().nullable(),
		runbook: z.string().nullable(),
		repos: z.array(
			z.object({
				sourceKind: z.enum(["folder", "url"]),
				url: z.string(),
				defaultBranch: z.string().nullable(),
				subPath: z.string().nullable(),
				connectionId: z.string().nullable(),
				serviceName: z.string(),
				/** A folder with no git; only a thread a person starts may run in it (#1020). */
				plain: z.boolean().optional(),
				/** A child thread's commit or ref; absent takes the default branch's tip (#1024). */
				at: z
					.string()
					.regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/)
					.optional(),
			}),
		),
	}),
);
export type ScheduledRun = z.infer<typeof ScheduledRunSchema>;

/** A project, service or no-subject thread's subject and code, frozen when it started (#1020). */
export const ThreadRunSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		subject: z.enum(["project", "service", "none"]),
		repositoryId: z.string().nullable(),
		serviceId: z.string().nullable(),
		/** The project's or service's name; null on a no-subject thread. */
		name: z.string().nullable(),
		repos: ScheduledRunSchema.shape.repos,
		/** Set on a no-subject helper started from an empty page. */
		place: HelperPlaceSchema.nullable().optional(),
		/** Set when a person chose to work in their own checkout: its top level, as the disk names it (#1024). */
		checkout: z.string().optional(),
		/** Set on a thread an agent started; it never borrows a checkout, whatever it carries (#1024). */
		byAgent: z.boolean().optional(),
	}),
);
export type ThreadRun = z.infer<typeof ThreadRunSchema>;
/** A run PrismaLens's restart cut off, taken up again (#981). Carried across boots, never recomputed. */
export const RestartRecoverySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Consecutive recoveries of this run; a finished turn starts the count again. */
		attempt: z.number().int().min(1),
		/** When PrismaLens was last alive before the stop. */
		stoppedAt: z.string(),
		/** The run's own last activity before the stop, boot-written events excluded. */
		lastActivityAt: z.string(),
		/** `operator`: Resume was pressed on a run PrismaLens did not resume itself. */
		by: z.enum(["auto", "operator"]),
	}),
);
export type RestartRecovery = z.infer<typeof RestartRecoverySchema>;

const RestartRunRefSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		investigationId: z.string(),
		/** Null for a scheduled check with no incident (#984). */
		incidentId: z.string().nullable(),
		incidentNumber: z.number().int().nullable(),
		title: z.string(),
	}),
);

/** What the last start did with the runs a stop cut off, for the once-per-device notice (#981). */
export const RestartSummarySchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			at: z.string(),
			/** When PrismaLens was last alive before this start; null on a first start. */
			stoppedAt: z.string().nullable(),
			resumed: z.array(RestartRunRefSchema),
			skipped: z.array(RestartRunRefSchema.extend({ reason: z.string() })),
		})
		.nullable(),
);
export type RestartSummary = z.infer<typeof RestartSummarySchema>;

export const InvestigationJobDataSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Null for a scheduled service check (#979). */
		incidentId: z.string().nullable(),
		/** Set on a scheduled service check: its frozen subject and values (#979). */
		scheduled: ScheduledRunSchema.optional(),
		/** Set on a project, service or no-subject thread (#1020). */
		thread: ThreadRunSchema.optional(),
		investigationId: z.string(),
		priority: z.enum(["low", "normal", "high", "critical"]).optional(),
		context: z.record(z.string(), z.unknown()).optional(),
		connectionIds: z.array(z.string()).optional(),
		alerts: z.array(FiringAlertSchema).optional(),
		/** The operator's brief for the agent (#743). */
		brief: z.string().max(4000).optional(),
		/** An alert started the run: nobody is there to answer an ask (#818 w5-29). */
		unattended: z.boolean().optional(),
		/**
		 * Wait for me (#1020): nobody watches, yet every ask past reads waits for a person, whatever
		 * the level, and lapses after ASK_TIMEOUT_MS; set with `unattended` false.
		 */
		waitForAsks: z.boolean().optional(),
		/** A side question (#1101 sheet §2): no PrismaLens tools, the strictest level, every ask refused. */
		toolFree: z.boolean().optional(),
		/** Who started the thread (#1020): an alert's or a schedule's run gets no GitHub token unless the host allows it. */
		startedBy: z.enum(["person", "alert", "schedule"]).optional(),
		...RunChoiceSchema.shape,
		/** Files that go with the brief, as the host stored them (R4.3). */
		attachments: z.array(JobAttachmentSchema).optional(),
		/** `chat`: a conversation `chat.text` started; it ends with no report (#673). */
		kind: InvestigationKindSchema.optional(),
		chat: z
			.object({
				text: z.string().max(MESSAGE_TEXT_MAX),
				attachments: z.array(JobAttachmentSchema).optional(),
				context: JobMessageContextSchema.optional(),
			})
			.optional(),
		/** A follow-up on a finished run: reopen its session and send this (#747). */
		resume: z
			.object({
				// A limit resume carries every message it re-sends whole, so it can pass one message's cap (#1024).
				text: z.string().max(200_000),
				/** The line's queue id: it is recorded as queued before a compaction that may fail (#1024). */
				messageId: z.string().uuid().optional(),
				/** Queued messages this line carries, so a later resume never sends them again (#1024). */
				delivers: z.array(z.string().uuid()).optional(),
				/** Why PrismaLens itself resumed the session, when it did (#1166). */
				cause: z.enum(RESUME_CAUSES).optional(),
				/** The wake this follow-up consumes; its admission ends the wake in the same transaction (#1024). */
				wakeId: z.string().uuid().optional(),
				mode: OperatorMessageModeSchema,
				/** `continue` takes a stopped run on to its report (R4.4); `chat` when absent. */
				kind: FollowUpKindSchema.optional(),
				attachments: z.array(JobAttachmentSchema).optional(),
				context: JobMessageContextSchema.optional(),
				/** A continued run already ran a tool before it was stopped. */
				sawEvidence: z.boolean().optional(),
				/** The composer's chips for this follow-up; absent fields keep the run's. */
				to: RunChoiceSchema.optional(),
				/** A fresh session of `to.harness`, seeded with the handoff, instead of loading the run's own. */
				handoff: z.boolean().optional(),
				/** With `handoff`: the seed is a summary of the record, not the whole handoff (#1024). */
				fresh: z.boolean().optional(),
				/** Compact with the agent's own command first; `only` sends `text` nowhere (#1024). */
				compact: z
					.object({
						command: z.string().min(1).max(64),
						instructions: z.string().max(2000).optional(),
						only: z.boolean().optional(),
					})
					.optional(),
				/** A rewind's edited message (#1193): never the thread's saved session; `fork` names its source. */
				rewind: z
					.object({
						rewindId: z.string().uuid(),
						fork: z
							.object({
								from: z.string().min(1),
								messageId: z.string().min(1).max(200),
								adapter: z.string().min(1),
								tail: z.object({
									prompts: z.number().int().nonnegative(),
									text: z.string(),
								}),
							})
							.nullable(),
						/** Why the session replays, for the divider; null with a fork. */
						why: z.string().max(200).nullable().optional(),
					})
					.optional(),
				/** A restart cut the run off: the agent is told its last command may not have completed. */
				afterRestart: z.boolean().optional(),
				/** PrismaLens composes the message when the job is claimed, from what it finds then (#981). */
				restart: RestartRecoverySchema.optional(),
				/** What the row said before the follow-up; a follow-up never changes it. */
				restore: z.object({
					status: WorkflowStatusSchema,
					completedAt: z.string().nullable(),
					error: z.string().nullable(),
				}),
			})
			.optional(),
	}),
);

export type InvestigationJobData = z.infer<typeof InvestigationJobDataSchema>;

/** Map an alert object or DB alert row into a FiringAlert projection. */
export function toFiringAlert(row: Record<string, unknown>): FiringAlert {
	const rawLabels = row.labels;
	let labels: Record<string, string> = {};
	if (typeof rawLabels === "string") {
		try {
			labels = JSON.parse(rawLabels) as Record<string, string>;
		} catch {
			labels = {};
		}
	} else if (rawLabels && typeof rawLabels === "object") {
		labels = rawLabels as Record<string, string>;
	}

	const rawAnnotations = row.annotations;
	let annotations: Record<string, string> = {};
	if (typeof rawAnnotations === "string") {
		try {
			annotations = JSON.parse(rawAnnotations) as Record<string, string>;
		} catch {
			annotations = {};
		}
	} else if (rawAnnotations && typeof rawAnnotations === "object") {
		annotations = { ...(rawAnnotations as Record<string, string>) };
	}

	if (row.description && !annotations.summary && !annotations.description) {
		annotations.summary = String(row.description);
	}

	const rawStartsAt = row.triggeredAt ?? row.startsAt ?? null;
	const startsAt =
		rawStartsAt instanceof Date
			? rawStartsAt.toISOString()
			: typeof rawStartsAt === "string"
				? rawStartsAt
				: null;

	return {
		alertname: (row.title as string) ?? (row.alertname as string) ?? "Alert",
		severity: (row.severity as string) ?? labels.severity ?? null,
		labels,
		annotations,
		startsAt,
	};
}

/** Stored event rows, parsed; a corrupt or unknown row is skipped, never thrown (#1024). */
export function parseEventRows(
	rows: readonly { event: string }[],
): CanonicalEvent[] {
	return rows.flatMap((row) => {
		let raw: unknown;
		try {
			raw = JSON.parse(row.event);
		} catch {
			return [];
		}
		const parsed = CanonicalEventSchema.safeParse(raw);
		return parsed.success ? [parsed.data] : [];
	});
}

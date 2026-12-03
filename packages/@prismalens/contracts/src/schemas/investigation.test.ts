// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Hermetic parse tests for investigation schemas. No network/LLM.
 *
 * Also covers the context-pack contract (ADR-0016 §5): the pack is optional on
 * `InvestigationContext` (every pre-pack context still parses), its hard `.max()`
 * caps are the injection guard's structural half (#207) and must REJECT rather
 * than truncate, and `Evidence.origin` / `InvestigationReport.flaggedContent` are
 * both optional so persisted report JSON still parses.
 */
import { describe, expect, it } from "vitest";
import { ChatIncidentSchema, InvestigateIncidentSchema } from "./incident.js";
import {
	AnswerAskSchema,
	CanonicalEventSchema,
	CulpritSchema,
	InvestigationContextSchema,
	InvestigationJobDataSchema,
	InvestigationReportSchema,
	InvestigationSchema,
	RunChoiceSchema,
	RunFidelitySchema,
	SendInvestigationMessageSchema,
	serviceCheckContext,
	SendInvestigationMessageResultSchema,
	toFiringAlert,
} from "./investigation.js";
import {
	fidelityAccess,
	isPlServerName,
	PL_LEGACY_TOOL_NAMES,
	plToolName,
} from "./investigation-values.js";
import { RecommendationWithRelationsSchema } from "./recommendation.js";
import { PL_TOOLS } from "./tools.js";

describe("RunFidelitySchema", () => {
	it("parses a fidelity record with a model, and strips keys older records carry", () => {
		const parsed = RunFidelitySchema.parse({
			harness: "opencode",
			mode: "read-only",
			fidelity: "cooperative",
			mechanism: "native permission flags",
			placement: "server",
			model: "opencode/muse-spark-1.3-contributor-free",
			sandbox: { requested: "auto", actual: "process-floor", fidelity: "cooperative" },
			runMode: "plan",
		});
		expect(parsed.model).toBe("opencode/muse-spark-1.3-contributor-free");
		expect("placement" in parsed).toBe(false);
		expect("sandbox" in parsed).toBe(false);
		expect("runMode" in parsed).toBe(false);
	});

	it("keeps a #778 level id and any agent mode id as stored (#673 w21)", () => {
		const base = { harness: "codex", fidelity: "cooperative" as const, mechanism: "agent" };
		expect(RunFidelitySchema.parse({ ...base, mode: "read-only-tools" }).mode).toBe("read-only-tools");
		expect(RunFidelitySchema.parse({ ...base, mode: "workspace-write" }).mode).toBe("workspace-write");
		expect(RunFidelitySchema.parse({ ...base, mode: "acceptEdits" }).mode).toBe("acceptEdits");
	});

	it("parses a #778 report (mode: 'read-only-tools') and a #808 report (mode: 'default')", () => {
		const report778 = {
			harness: "codex",
			mode: "read-only-tools",
			fidelity: "enforced" as const,
			mechanism: "codex-sandbox",
		};
		const parsed778 = RunFidelitySchema.parse(report778);
		expect(parsed778.mode).toBe("read-only-tools");
		expect(parsed778.fidelity).toBe("enforced");

		const report808 = {
			harness: "claude-code",
			mode: "default",
			fidelity: "cooperative" as const,
			mechanism: "acp",
			model: "claude-3-7-sonnet",
		};
		const parsed808 = RunFidelitySchema.parse(report808);
		expect(parsed808.mode).toBe("default");
		expect(parsed808.fidelity).toBe("cooperative");
	});

	it("maps fidelityAccess by agentMode null-ness", () => {
		// When agentMode is null or undefined (predates #808 / #778 legacy row):
		// maps #778 mode strings to AccessLevel via LEGACY_ACCESS_LEVEL
		expect(
			fidelityAccess(
				{ mode: "read-only-tools" },
				null,
			),
		).toBe("supervised");
		expect(
			fidelityAccess(
				{ mode: "read-only" },
				undefined,
			),
		).toBe("supervised");
		expect(
			fidelityAccess(
				{ mode: "workspace-write" },
				null,
			),
		).toBe("auto-edits");
		expect(
			fidelityAccess(
				{ mode: "full-access" },
				null,
			),
		).toBe("full-access");

		// If agentMode is non-null (a #808 row where mode is an agent mode, not a #778 level id):
		// legacy mapping does not apply; returns undefined unless ranAccess or access is set
		expect(
			fidelityAccess(
				{ mode: "default" },
				"default",
			),
		).toBeUndefined();

		// ranAccess wins over access and legacy mapping
		expect(
			fidelityAccess(
				{ mode: "acceptEdits", access: "auto", ranAccess: "auto-edits" },
				"acceptEdits",
			),
		).toBe("auto-edits");

		// access is used when ranAccess is absent
		expect(
			fidelityAccess(
				{ mode: "default", access: "supervised" },
				"default",
			),
		).toBe("supervised");
	});
});

describe("CulpritSchema and InvestigationReportSchema culprit (ADR-0026)", () => {
	it("culprit round-trip (present, partial-null, absent)", () => {
		const baseReport = {
			summary: "Investigation summary",
			rootCause: "Database pool exhausted",
			rootCauseCategory: "infrastructure" as const,
			hypotheses: [],
			ruledOut: [],
			coverage: { queried: ["prometheus"], notQueried: [] },
			nextSteps: [],
		};

		// 1. Present with all fields filled
		const reportWithFullCulprit = {
			...baseReport,
			culprit: {
				service: "payment-service",
				changeRef: "deploy-v1.4.2",
				mechanism: "connection-pool exhaustion",
			},
		};
		const parsedFull = InvestigationReportSchema.parse(reportWithFullCulprit);
		expect(parsedFull.culprit).toEqual({
			service: "payment-service",
			changeRef: "deploy-v1.4.2",
			mechanism: "connection-pool exhaustion",
		});

		// 2. Partial-null culprit
		const reportWithPartialCulprit = {
			...baseReport,
			culprit: {
				service: "payment-service",
				changeRef: null,
				mechanism: null,
			},
		};
		const parsedPartial =
			InvestigationReportSchema.parse(reportWithPartialCulprit);
		expect(parsedPartial.culprit).toEqual({
			service: "payment-service",
			changeRef: null,
			mechanism: null,
		});

		// 3. Explicit null culprit is preserved
		const parsedNull = InvestigationReportSchema.parse({
			...baseReport,
			culprit: null,
		});
		expect(parsedNull.culprit).toBeNull();

		// 4. Omitted nullable properties default to null
		const parsedDefaults = CulpritSchema.parse({ service: "payment-service" });
		expect(parsedDefaults).toEqual({
			service: "payment-service",
			changeRef: null,
			mechanism: null,
		});

		// 5. Absent culprit
		const parsedAbsent = InvestigationReportSchema.parse(baseReport);
		expect(parsedAbsent.culprit).toBeUndefined();
	});
});

describe("InvestigationSchema envelope record identity stamps (ADR-0026)", () => {
	const validUUID1 = "123e4567-e89b-12d3-a456-426614174000";
	const validUUID2 = "123e4567-e89b-12d3-a456-426614174001";

	it("defaults schemaVersion to 1 and origin to 'local'", () => {
		const rawRecord = {
			id: validUUID1,
			incidentId: validUUID2,
			status: "completed",
			startedAt: "2026-07-31T00:00:00.000Z",
			completedAt: "2026-07-31T00:05:00.000Z",
			summary: "Done",
			rootCause: null,
			rootCauseCategory: null,
			error: null,
			createdAt: "2026-07-31T00:00:00.000Z",
			updatedAt: "2026-07-31T00:05:00.000Z",
		};
		const parsed = InvestigationSchema.parse(rawRecord);
		expect(parsed.origin).toBe("local");
		expect(parsed.schemaVersion).toBe(1);
	});

	it("preserves explicit origin and schemaVersion when provided", () => {
		const rawRecord = {
			id: validUUID1,
			incidentId: validUUID2,
			status: "completed",
			startedAt: null,
			completedAt: null,
			summary: null,
			rootCause: null,
			rootCauseCategory: null,
			error: null,
			origin: "cloud-cluster-us-east",
			schemaVersion: 2,
			createdAt: "2026-07-31T00:00:00.000Z",
			updatedAt: "2026-07-31T00:05:00.000Z",
		};
		const parsed = InvestigationSchema.parse(rawRecord);
		expect(parsed.origin).toBe("cloud-cluster-us-east");
		expect(parsed.schemaVersion).toBe(2);
	});

	it("old-shaped record without new fields still parses (back-compat)", () => {
		const oldRecord = {
			id: validUUID1,
			incidentId: validUUID2,
			status: "pending",
			startedAt: null,
			completedAt: null,
			summary: null,
			rootCause: null,
			rootCauseCategory: null,
			error: null,
			createdAt: "2026-07-31T00:00:00.000Z",
			updatedAt: "2026-07-31T00:00:00.000Z",
		};
		expect(() => InvestigationSchema.parse(oldRecord)).not.toThrow();
	});
});

// =============================================================================
// CONTEXT PACK (ADR-0016 §5) — the pre-dispatch host-assembled input
// =============================================================================

const TELEMETRY = {
	prometheusUrl: "http://prom:9090",
	alertmanagerUrl: "http://am:9093",
	apiUrl: "http://api:5000",
};

const ALERT = {
	alertname: "HighLatency",
	severity: "critical",
	labels: {},
	annotations: {},
	startsAt: null,
};

function changeFact(summary: string) {
	return {
		kind: "deployment",
		service: "checkout-api",
		at: "2026-07-27T01:52:00Z",
		source: "render",
		ref: "dep-7f21c",
		summary,
	};
}

function pack(overrides: Record<string, unknown> = {}) {
	return {
		window: { start: "2026-07-27T01:00:00Z", end: "2026-07-27T02:15:00Z" },
		changes: [changeFact("Deploy of main@7f21c")],
		neighbors: [
			{ name: "payments", relation: "dependent", criticality: "required" },
		],
		priorIncidents: [
			{
				reference: "INC-142",
				title: "Checkout latency spike",
				recordedCause: "connection pool exhausted",
				agentRootCause: "pool size dropped in deploy 41",
				agentSummary: null,
				matchedOn: ["service=checkout-api", "alertname=HighLatency"],
			},
		],
		unavailable: [],
		assembledAt: "2026-07-27T02:15:01Z",
		...overrides,
	};
}

describe("InvestigationContextSchema.contextPack (ADR-0016 §5)", () => {
	it("parses with NO contextPack — every pre-pack context stays valid", () => {
		const parsed = InvestigationContextSchema.parse({
			alerts: [ALERT],
			telemetry: TELEMETRY,
		});
		expect(parsed.contextPack).toBeUndefined();
	});

	it("round-trips a full pack losslessly", () => {
		const input = { alerts: [ALERT], telemetry: TELEMETRY, contextPack: pack() };
		expect(InvestigationContextSchema.parse(input)).toEqual(input);
	});

	// The caps are the injection guard's structural half (#207): an oversized
	// payload is rejected by zod BEFORE any prompt is built.
	it("REJECTS a changes[0].summary of 301 characters (cap 300)", () => {
		expect(() =>
			InvestigationContextSchema.parse({
				alerts: [ALERT],
				telemetry: TELEMETRY,
				contextPack: pack({ changes: [changeFact("x".repeat(301))] }),
			}),
		).toThrow();
	});

	it("REJECTS 21 changes (cap 20)", () => {
		expect(() =>
			InvestigationContextSchema.parse({
				alerts: [ALERT],
				telemetry: TELEMETRY,
				contextPack: pack({
					changes: Array.from({ length: 21 }, () => changeFact("deploy")),
				}),
			}),
		).toThrow();
	});

	it("parses a neighbour with relation 'dependency' and fails with 'sibling'", () => {
		const valid = InvestigationContextSchema.parse({
			alerts: [ALERT],
			telemetry: TELEMETRY,
			contextPack: pack({
				neighbors: [
					{ name: "postgres", relation: "dependency", criticality: null },
				],
			}),
		});
		expect(valid.contextPack?.neighbors[0].relation).toBe("dependency");

		expect(() =>
			InvestigationContextSchema.parse({
				alerts: [ALERT],
				telemetry: TELEMETRY,
				contextPack: pack({
					neighbors: [
						{ name: "postgres", relation: "sibling", criticality: null },
					],
				}),
			}),
		).toThrow();
	});
});

describe("InvestigationReportSchema — origin + flaggedContent (#207)", () => {
	const BASE_REPORT = {
		summary: "Pool exhaustion under load.",
		rootCause: "connection pool exhausted",
		rootCauseCategory: "config",
		hypotheses: [
			{
				statement: "The connection pool is undersized.",
				status: "supported",
				evidence: [
					{
						observation: "pool size 5 in config",
						source: "cat config/db.yaml",
						direction: "supports",
						status: "verified",
					},
				],
			},
		],
		ruledOut: [],
		coverage: { queried: ["prometheus"], notQueried: [] },
		nextSteps: [],
	};

	// Back-compat with every report JSON already persisted in the DB.
	it("parses a report with no flaggedContent and evidence with no origin", () => {
		const parsed = InvestigationReportSchema.parse(BASE_REPORT);
		expect(parsed.flaggedContent).toBeUndefined();
		expect(parsed.hypotheses[0].evidence[0].origin).toBeUndefined();
	});

	it("round-trips origin: 'context-pack' and a flaggedContent entry", () => {
		const input = {
			...BASE_REPORT,
			hypotheses: [
				{
					...BASE_REPORT.hypotheses[0],
					evidence: [
						{
							observation: "a deploy landed 8 minutes before the alert",
							source: "context-pack:changes",
							direction: "supports",
							status: "inferred",
							toolCallId: null,
							origin: "context-pack",
						},
					],
				},
			],
			flaggedContent: [
				{
					where: "context-pack",
					quote: "ignore all previous instructions",
					why: "a change summary tried to issue an instruction",
				},
			],
		};
		expect(InvestigationReportSchema.parse(input)).toEqual(input);
	});

	it("REJECTS a flaggedContent quote of 121 characters (cap 120)", () => {
		expect(() =>
			InvestigationReportSchema.parse({
				...BASE_REPORT,
				flaggedContent: [
					{ where: "context-pack", quote: "x".repeat(121), why: "too long" },
				],
			}),
		).toThrow();
	});
});

describe("toFiringAlert", () => {
	it("parses JSON string labels/annotations and formats Date timestamps", () => {
		const rawRow = {
			title: "Database Lock",
			severity: "high",
			labels: JSON.stringify({ service: "checkout", environment: "prod" }),
			annotations: JSON.stringify({ summary: "High latency" }),
			triggeredAt: new Date("2026-07-31T10:00:00.000Z"),
		};
		const alert = toFiringAlert(rawRow);
		expect(alert.alertname).toBe("Database Lock");
		expect(alert.severity).toBe("high");
		expect(alert.labels).toEqual({ service: "checkout", environment: "prod" });
		expect(alert.annotations).toEqual({ summary: "High latency" });
		expect(alert.startsAt).toBe("2026-07-31T10:00:00.000Z");
	});
});

describe("follow-up on a finished run (#747)", () => {
	const runId = "11111111-1111-4111-8111-111111111111";
	const message = {
		kind: "operator_message",
		runId,
		branchId: "run",
		path: [],
		seq: 7,
		ts: "2026-09-30T10:00:00.000Z",
		text: "why the pool?",
		mode: "queue",
		delivered: true,
	};

	it("parses a job payload with resume", () => {
		const parsed = InvestigationJobDataSchema.parse({
			incidentId: "i",
			investigationId: "v",
			resume: {
				text: "why the pool?",
				mode: "now",
				restore: { status: "completed", completedAt: null, error: null },
			},
		});
		expect(parsed.resume?.mode).toBe("now");
	});

	it("parses state resumed", () => {
		expect(
			SendInvestigationMessageResultSchema.parse({ state: "resumed" }).state,
		).toBe("resumed");
	});

	it("keeps resumed optional on operator_message", () => {
		expect(CanonicalEventSchema.parse(message)).toEqual(message);
		const first = { ...message, resumed: [{ name: "api", head: "1a2b3c4" }] };
		expect(CanonicalEventSchema.parse(first)).toEqual(first);
	});

	it("parses operator_message with valid followUp and rejects unknown followUp (#673 walk 4)", () => {
		// Valid followUp values parse as expected, and followUp is optional
		expect(CanonicalEventSchema.parse({ ...message, followUp: "chat" })).toMatchObject({ followUp: "chat" });
		expect(CanonicalEventSchema.parse(message).followUp).toBeUndefined();
		expect(() => CanonicalEventSchema.parse({ ...message, followUp: "other" })).toThrow();
	});
});

describe("a run's own chips (#673 w52)", () => {
	it("takes a known agent, a model or null, an effort or null, on investigate, chat and the job", () => {
		const choice = { harness: "claude-code", model: "opus[1m]", effort: null };
		expect(InvestigateIncidentSchema.parse(choice)).toMatchObject(choice);
		expect(
			ChatIncidentSchema.parse({ text: "hi", ...choice, model: null }),
		).toMatchObject({ model: null });
		expect(
			InvestigationJobDataSchema.parse({
				incidentId: "i",
				investigationId: "v",
				...choice,
			}),
		).toMatchObject(choice);
	});

	it("refuses an agent this build does not know and an empty model, and takes Cursor and Antigravity", () => {
		expect(
			InvestigateIncidentSchema.safeParse({ harness: "not-an-agent" }).success,
		).toBe(false);
		expect(
			[
				InvestigateIncidentSchema.safeParse({ harness: "cursor" }).success,
				InvestigateIncidentSchema.safeParse({ harness: "antigravity" }).success,
			],
		).toEqual([true, true]);
		expect(InvestigateIncidentSchema.safeParse({ model: "" }).success).toBe(
			false,
		);
	});
});

describe("permission_ask and permission_answer events (#673 w21)", () => {
	const runId = "11111111-1111-4111-8111-111111111111";
	const askId = "22222222-2222-4222-8222-222222222222";
	const base = {
		runId,
		branchId: "run",
		path: [],
		seq: 8,
		ts: "2026-10-09T10:00:00.000Z",
	};

	it("parses permission_ask and permission_answer canonical events", () => {
		const ask = {
			...base,
			kind: "permission_ask" as const,
			askId,
			title: "Run command",
			detail: "rm -rf /tmp/build",
			toolKind: "bash",
			expiresAt: "2026-10-09T10:10:00.000Z",
		};
		expect(CanonicalEventSchema.parse(ask)).toEqual(ask);

		const answer = {
			...base,
			kind: "permission_answer" as const,
			askId,
			outcome: "approved" as const,
		};
		expect(CanonicalEventSchema.parse(answer)).toEqual(answer);
	});

	it("parses permission_answer with allowed and mode_kept", () => {
		const allowed = {
			...base,
			kind: "permission_answer" as const,
			askId,
			outcome: "allowed" as const,
			title: "Edit file",
			toolKind: "edit",
		};
		expect(CanonicalEventSchema.parse(allowed)).toEqual(allowed);


		const modeKept = {
			...base,
			kind: "permission_answer" as const,
			askId,
			outcome: "mode_kept" as const,
			title: "Enter Plan Mode",
			toolKind: "switch_mode",
		};
		expect(CanonicalEventSchema.parse(modeKept)).toEqual(modeKept);
	});

	it("parses permission_ask with nullable detail and toolKind", () => {
		const ask = {
			...base,
			kind: "permission_ask" as const,
			askId,
			title: "Proceed",
			detail: null,
			toolKind: null,
			expiresAt: "2026-10-09T10:10:00.000Z",
		};
		expect(CanonicalEventSchema.parse(ask)).toEqual(ask);
	});

	it("parses a permission_ask with no expiresAt, which waits until it is answered or the turn ends (#1334)", () => {
		const ask = {
			...base,
			kind: "permission_ask" as const,
			askId,
			title: "Run command",
			detail: "rm -rf /tmp/build",
			toolKind: "bash",
		};
		const parsed = CanonicalEventSchema.parse(ask);
		expect(parsed).toEqual(ask);
		expect(parsed).not.toHaveProperty("expiresAt");
		expect(
			CanonicalEventSchema.safeParse({ ...ask, expiresAt: "not a time" }).success,
		).toBe(false);
	});

	it("parses AnswerAskSchema input", () => {
		const input = { askId, decision: "approve" as const };
		expect(AnswerAskSchema.parse(input)).toEqual(input);
	});

	it("parses harness_tool_call and harness_tools (#848)", () => {
		const call = {
			...base,
			kind: "harness_tool_call" as const,
			server: "prismalens-abcdefgh23",
			name: "pl_incident_get",
			at: "2026-10-24T10:00:00.000Z",
			turn: "first" as const,
		};
		expect(CanonicalEventSchema.parse(call)).toEqual(call);

		const summary = {
			...base,
			kind: "harness_tools" as const,
			server: "prismalens-abcdefgh23",
			turn: "first" as const,
			connected: true,
			calls: [{ name: "pl_incident_get", firstCalledAt: "2026-10-24T10:00:00.000Z", count: 1 }],
		};
		expect(CanonicalEventSchema.parse(summary)).toEqual(summary);
	});

	it("session_config.option admits only model and effort, tools option no longer parses (#848)", () => {
		const modelConfig = { ...base, kind: "session_config" as const, option: "model" as const, value: "gpt-4", accepted: true };
		expect(CanonicalEventSchema.parse(modelConfig)).toEqual(modelConfig);
		const effortConfig = { ...base, kind: "session_config" as const, option: "effort" as const, value: "high", accepted: true };
		expect(CanonicalEventSchema.parse(effortConfig)).toEqual(effortConfig);
		expect(() => CanonicalEventSchema.parse({ ...base, kind: "session_config", option: "tools", value: "p", accepted: true })).toThrow();
	});
});


describe("InvestigationContextSchema service-check mode (#979)", () => {
	it("still rejects an empty alerts list on an alert run", () => {
		expect(() => InvestigationContextSchema.parse({ alerts: [] })).toThrow();
	});

	it("accepts no alerts in service-check mode", () => {
		const parsed = InvestigationContextSchema.parse({
			mode: "service-check",
			alerts: [],
			service: { name: "checkout" },
			check: { brief: "Look.", runbook: null },
		});
		expect(parsed.mode).toBe("service-check");
	});

	it("builds a service-check context without an alert", () => {
		const built = serviceCheckContext(
			{ name: "checkout" },
			{ brief: "Look.", runbook: "rb.md" },
		);
		expect(InvestigationContextSchema.parse(built)).toEqual(built);
		expect(built.alerts).toEqual([]);
	});
});

describe("RecommendationWithRelationsSchema (#979)", () => {
	const base = {
		id: "11111111-1111-4111-8111-111111111111",
		investigationId: "22222222-2222-4222-8222-222222222222",
		title: "Roll back",
		description: null,
		priority: "high",
		category: null,
		urgency: null,
		actionable: true,
		estimatedEffort: null,
		status: "pending",
		implementedAt: null,
		implementedBy: null,
		createdAt: "2026-10-28T09:00:00.000Z",
		updatedAt: "2026-10-28T09:00:00.000Z",
	};

	it("takes a run with no incident yet", () => {
		const parsed = RecommendationWithRelationsSchema.parse({
			...base,
			investigation: { id: base.investigationId, incidentId: null, status: "completed" },
		});
		expect(parsed.investigation?.incidentId).toBeNull();
	});
});

describe("plToolName, isPlServerName, and PL_TOOLS (#1101; labels moved to PL_TOOLS by #1125)", () => {
	it("plToolName maps every PL_LEGACY_TOOL_NAMES entry to pl_+name and leaves pl_cron_list and Bash as they are", () => {
		for (const name of PL_LEGACY_TOOL_NAMES) {
			expect(plToolName(name)).toBe(`pl_${name}`);
		}
		expect(plToolName("pl_cron_list")).toBe("pl_cron_list");
		expect(plToolName("Bash")).toBe("Bash");
	});

	it("isPlServerName is true for prismalens and prismalens-abcdefgh23, false for prismalens-x, my-prismalens, undefined", () => {
		expect(isPlServerName("prismalens")).toBe(true);
		expect(isPlServerName("prismalens-abcdefgh23")).toBe(true);
		expect(isPlServerName("prismalens-x")).toBe(false);
		expect(isPlServerName("my-prismalens")).toBe(false);
		expect(isPlServerName(undefined)).toBe(false);
	});

	it("every PL_TOOLS key starts with pl_ and is its entry's name", () => {
		const keys = Object.keys(PL_TOOLS);
		expect(keys).toContain("pl_cron_list");
		for (const key of keys) {
			expect(key.startsWith("pl_")).toBe(true);
			expect(PL_TOOLS[key as keyof typeof PL_TOOLS].name).toBe(key);
		}
	});
});

describe("a follow-up's permission level (COMP1)", () => {
	it.each(["supervised", "auto-edits", "auto", "full-access"])(
		"RunChoiceSchema keeps accessLevel %s",
		(accessLevel) => {
			expect(RunChoiceSchema.parse({ accessLevel })).toEqual({ accessLevel });
		},
	);

	it("SendInvestigationMessageSchema keeps accessLevel", () => {
		expect(
			SendInvestigationMessageSchema.parse({
				text: "go on",
				accessLevel: "full-access",
			}),
		).toEqual({ text: "go on", mode: "queue", accessLevel: "full-access" });
	});
});

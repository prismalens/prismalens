// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Alert schemas
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	type AlertStatus,
	AlertStatusSchema,
	DateStringSchema,
	QueryBooleanSchema,
	SeveritySchema,
} from "./common.js";
import { ServiceSchema } from "./service.js";

// =============================================================================
// ALERT SCHEMAS
// =============================================================================

export const AlertSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		dedupKey: z.string(),
		fingerprint: z.string().nullable(),
		externalId: z.string().nullable(),
		title: z.string().min(1),
		description: z.string().nullable(),
		severity: SeveritySchema,
		status: AlertStatusSchema,
		source: z.string().nullable(),
		sourceUrl: z.string().nullable(),
		serviceId: z.string().uuid().nullable(),
		incidentId: z.string().uuid().nullable(),
		tags: z.array(z.string()).nullable(),
		labels: z.record(z.string(), z.string()).nullable(),
		triggeredAt: DateStringSchema,
		acknowledgedAt: DateStringSchema.nullable(),
		resolvedAt: DateStringSchema.nullable(),
		occurrenceCount: z.number().int(),
		lastOccurrence: DateStringSchema,
		rawPayload: z.string().nullable(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
	}),
);

// =============================================================================
// ALERT WITH RELATIONS
// =============================================================================

// Minimal incident reference to avoid circular dependency
const IncidentRefSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		number: z.number().int(),
		title: z.string(),
		status: z.string(),
		severity: z.string(),
	}),
);

export const AlertWithRelationsSchema = /* @__PURE__ */ lazySchema(() =>
	AlertSchema.extend({
		service: ServiceSchema.nullable().optional(),
		incident: IncidentRefSchema.nullable().optional(),
	}),
);

// =============================================================================
// SUPPRESSION ATTRIBUTION
// =============================================================================

// =============================================================================
// ALERT QUERY SCHEMAS
// =============================================================================

export const AlertQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		status: AlertStatusSchema.optional(),
		severity: SeveritySchema.optional(),
		serviceId: z.string().uuid().optional(),
		incidentId: z.string().uuid().optional(),
		hasIncident: QueryBooleanSchema.optional(),
		// No incident AND status in UNASSIGNED_ALERT_STATUSES. Server-side because
		// `limit` caps at 100: a browser-side predicate windows all statuses first.
		unassigned: QueryBooleanSchema.optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
		offset: z.coerce.number().int().min(0).default(0),
	}),
);

// =============================================================================
// ALERT STATS
// =============================================================================

export const AlertStatsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		total: z.number().int(),
		byStatus: z.record(z.string(), z.number().int()),
		bySeverity: z.record(z.string(), z.number().int()),
	}),
);

// =============================================================================
// UNASSIGNED ALERTS DEFINITION
// =============================================================================

// Applied only by AlertsService.findAll, via AlertQuerySchema.unassigned. A
// second client-side copy is what made the dashboard and the tab disagree.
export const UNASSIGNED_ALERT_STATUSES = [
	"triggered",
	"acknowledged",
] as const satisfies readonly AlertStatus[];

export type UnassignedAlertStatus = (typeof UNASSIGNED_ALERT_STATUSES)[number];

// =============================================================================
// TYPE EXPORTS
// =============================================================================

export type Alert = z.infer<typeof AlertSchema>;
export type AlertWithRelations = z.infer<typeof AlertWithRelationsSchema>;
export type AlertQuery = z.infer<typeof AlertQuerySchema>;
export type AlertStats = z.infer<typeof AlertStatsSchema>;

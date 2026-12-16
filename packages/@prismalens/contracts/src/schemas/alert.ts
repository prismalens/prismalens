// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Alert schemas
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	AlertStatusSchema,
	DateStringSchema,
	SeveritySchema,
} from "./common.js";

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

export type Alert = z.infer<typeof AlertSchema>;

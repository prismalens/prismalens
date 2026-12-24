// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Common schemas shared across all entities
 * Includes enums, pagination, and utility schemas
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

// =============================================================================
// ENUMS - Mirroring Prisma schema enums
// =============================================================================

// Investigation & Workflow
export const WorkflowStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["pending", "running", "completed", "failed", "cancelled"]),
);

export const RootCauseCategorySchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["code", "config", "infrastructure", "external", "unknown"]),
);

export const ExecutionStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["pending", "running", "completed", "failed"]),
);

export const ToolCategorySchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["file", "search", "github", "logs", "analysis"]),
);

export const HypothesisStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum([
		"confirmed", // direct evidence
		"supported", // consistent with evidence
		"speculative", // no evidence yet
		"refuted",
	]),
);

export const EvidenceStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum([
		"verified", // a tool directly showed it
		"inferred", // reasoned, not directly observed
	]),
);

export const EvidenceDirectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["supports", "contradicts"]),
);

// Recommendations
export const RecommendationPrioritySchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["critical", "high", "medium", "low"]),
);

// Settings
export const SettingTypeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["string", "number", "boolean", "json", "encrypted"]),
);

export const SettingCategorySchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["general", "correlation", "ai", "notifications", "setup"]),
);

// Integrations
export const ConnectionStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum([
		"ACTIVE",
		"TOKEN_EXPIRED",
		"REFRESH_FAILED",
		"CREDENTIALS_INVALID",
		"REVOKED",
		"ERROR",
	]),
);

// =============================================================================
// PAGINATION & COMMON QUERY SCHEMAS
// =============================================================================

/**
 * Accepts booleans and case-insensitive "true"/"false" strings. Query params arrive as
 * strings where Boolean("false") is true, so z.coerce.boolean() must never be used.
 */
export const QueryBooleanSchema = /* @__PURE__ */ lazySchema(() =>
	z.preprocess((val) => {
		if (typeof val === "string") {
			const lower = val.toLowerCase();
			if (lower === "true") return true;
			if (lower === "false") return false;
		}
		return val;
	}, z.boolean()),
);

export const PaginationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		limit: z.coerce.number().int().min(1).max(100).default(50),
		offset: z.coerce.number().int().min(0).default(0),
	}),
);

export const paginatedResponseSchema = <T extends z.ZodTypeAny>(
	itemSchema: T,
) =>
	z.object({
		data: z.array(itemSchema),
		// Bounds mirror PaginationSchema: a response can never report a negative
		// total/offset, and limit is the request limit that was applied.
		pagination: z.object({
			total: z.number().int().min(0),
			limit: z.number().int().min(1).max(100),
			offset: z.number().int().min(0),
			hasMore: z.boolean(),
		}),
	});

export type PaginatedResponse<T> = {
	data: T[];
	pagination: {
		total: number;
		limit: number;
		offset: number;
		hasMore: boolean;
	};
};

export const IdParamSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
	}),
);

// =============================================================================
// DATE HANDLING
// =============================================================================

// For API responses - dates are serialized as ISO strings
export const DateStringSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().datetime(),
);

// For coercing string dates to Date objects when needed
export const CoerceDateSchema = /* @__PURE__ */ lazySchema(() =>
	z.coerce.date(),
);

// =============================================================================
// COMMON RESPONSE SCHEMAS
// =============================================================================

export const SuccessResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		success: z.boolean(),
	}),
);

export const MessageResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		message: z.string(),
	}),
);

// =============================================================================
// TYPE EXPORTS
// =============================================================================

export type WorkflowStatus = z.infer<typeof WorkflowStatusSchema>;
export type RootCauseCategory = z.infer<typeof RootCauseCategorySchema>;
export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;
export type ToolCategory = z.infer<typeof ToolCategorySchema>;
export type HypothesisStatus = z.infer<typeof HypothesisStatusSchema>;
export type EvidenceStatus = z.infer<typeof EvidenceStatusSchema>;
export type EvidenceDirection = z.infer<typeof EvidenceDirectionSchema>;
export type RecommendationPriority = z.infer<
	typeof RecommendationPrioritySchema
>;
export type SettingType = z.infer<typeof SettingTypeSchema>;
export type SettingCategory = z.infer<typeof SettingCategorySchema>;
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;
export type Pagination = z.infer<typeof PaginationSchema>;

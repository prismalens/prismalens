// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A service row, as incidents still name it
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	DateStringSchema,
	ServiceTierSchema,
	ServiceTypeSchema,
} from "./common.js";
import { IconSourceSchema } from "./repository.js";

// =============================================================================
// SERVICE SCHEMAS
// =============================================================================

export const ServiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		name: z.string().min(1),
		displayName: z.string().nullable(),
		description: z.string().nullable(),
		type: ServiceTypeSchema,
		tier: ServiceTierSchema,
		team: z.string().nullable(),
		slackChannel: z.string().nullable(),
		tags: z.array(z.string()).nullable(),
		metadata: z.record(z.string(), z.unknown()).nullable(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
		/** Its primary project's logo; absent means the monogram (#1024 E). */
		iconUrl: z.string().optional(),
		iconSource: IconSourceSchema.optional(),
	}),
);

/** The longest investigation notes a service keeps. */
export const SERVICE_NOTES_MAX = 4096;

/** `metadata.investigation` as the services API checks it; other keys pass as stored. */
export const ServiceInvestigationMetadataSchema = /* @__PURE__ */ lazySchema(
	() =>
		z
			.object({
				/** What the agent should know first about this service (#673). */
				notes: z.string().max(SERVICE_NOTES_MAX).optional(),
			})
			.passthrough(),
);
export type ServiceInvestigationMetadata = z.infer<
	typeof ServiceInvestigationMetadataSchema
>;

export type Service = z.infer<typeof ServiceSchema>;

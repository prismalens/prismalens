// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Shared Enums for PrismaLens API
 *
 * Derived from @prismalens/contracts/schemas (SSOT).
 * Runtime enum objects are compatible with class-validator @IsEnum() decorator.
 *
 * @module shared/enums
 */
import { WorkflowStatusSchema } from "@prismalens/contracts/schemas";

export const WorkflowStatus = WorkflowStatusSchema.enum;

export type WorkflowStatus =
	(typeof WorkflowStatus)[keyof typeof WorkflowStatus];

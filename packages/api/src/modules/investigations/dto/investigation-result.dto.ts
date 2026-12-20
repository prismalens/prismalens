// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type InvestigationReport,
	TURN_OUTCOMES,
	type TurnOutcome,
} from "@prismalens/contracts";
import { IsEnum, IsIn, IsObject, IsOptional, IsString } from "class-validator";
import {
	RootCauseCategory,
	WorkflowStatus,
} from "../../../shared/enums/index.js";

/**
 * Subset of WorkflowStatus for result status (only completed or failed)
 */
type ResultStatus = Extract<WorkflowStatus, "completed" | "failed">;

const ResultStatusEnum = {
	completed: WorkflowStatus.completed,
	failed: WorkflowStatus.failed,
} as const;

export class InternalInvestigationResultDto {
	@IsEnum(ResultStatusEnum)
	status!: ResultStatus;

	/** Null for a service check no finding has linked to an incident (#979). */
	@IsOptional()
	@IsString()
	incidentId!: string | null;

	/** Executive summary of findings */
	@IsOptional()
	@IsString()
	summary?: string;

	/** Identified root cause */
	@IsOptional()
	@IsString()
	rootCause?: string;

	/** Root cause category */
	@IsOptional()
	@IsEnum(RootCauseCategory)
	rootCauseCategory?: RootCauseCategory;

	@IsOptional()
	@IsObject()
	report?: InvestigationReport;

	/** Error message if failed */
	@IsOptional()
	@IsString()
	error?: string;

	/** A follow-up `continue` that reported: its message was answered (#673 w59). */
	@IsOptional()
	@IsIn(TURN_OUTCOMES)
	lastTurnOutcome?: TurnOutcome;

	/** Timeline entry for completion (optional - can be created separately) */
	@IsOptional()
	@IsObject()
	timelineEntry?: {
		title: string;
		description?: string;
		metadata?: Record<string, unknown>;
	};
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { TURN_OUTCOMES, type TurnOutcome } from "@prismalens/contracts";
import { IsEnum, IsIn, IsOptional, IsString } from "class-validator";
import { WorkflowStatus } from "../../../shared/enums/index.js";

/**
 * Subset of WorkflowStatus for result status (only completed or failed)
 */
type ResultStatus = Extract<WorkflowStatus, "completed" | "failed">;

const ResultStatusEnum = {
	completed: WorkflowStatus.completed,
	failed: WorkflowStatus.failed,
} as const;

export class InternalThreadResultDto {
	@IsEnum(ResultStatusEnum)
	status!: ResultStatus;

	/** What the run says it did. */
	@IsOptional()
	@IsString()
	summary?: string;

	/** Error message if failed */
	@IsOptional()
	@IsString()
	error?: string;

	/** How the message this run answered ended (#673 w59). */
	@IsOptional()
	@IsIn(TURN_OUTCOMES)
	lastTurnOutcome?: TurnOutcome;
}

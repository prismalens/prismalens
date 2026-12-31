// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { TurnOutcome } from "@prismalens/wire";
import type { WorkflowStatus } from "../../../shared/enums/index.js";

/**
 * Subset of WorkflowStatus for result status (only completed or failed)
 */
type ResultStatus = Extract<WorkflowStatus, "completed" | "failed">;

export interface InternalThreadResultDto {
	status: ResultStatus;

	/** What the run says it did. */
	summary?: string;

	/** Error message if failed */
	error?: string;

	/** How the message this run answered ended (#673 w59). */
	lastTurnOutcome?: TurnOutcome;
}

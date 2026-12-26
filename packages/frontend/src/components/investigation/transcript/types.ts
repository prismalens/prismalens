// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import type { ComponentType } from "react";

export interface TranscriptNodeProps {
	event: CanonicalEvent;
	runId?: string;
	/** Who else sent this message before the others: "you" or a name. */
	nowBy?: string;
	/** On a received message its agent got while it worked: `wentOn` when it can't say it read it. */
	steered?: "read" | "wentOn";
	/** What you did to it while it waited. */
	changed?: "edited" | "removed";
}

/** One event kind the transcript's own branches leave unhandled, drawn by a lane. */
export interface TranscriptNodeEntry {
	Node: ComponentType<TranscriptNodeProps>;
}

export type TranscriptNodes = Partial<
	Record<CanonicalEvent["kind"], TranscriptNodeEntry>
>;

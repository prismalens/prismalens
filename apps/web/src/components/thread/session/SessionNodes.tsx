// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CompactionMethod } from "@prismalens/wire";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/lib/format-time";
import { isNextTry } from "@/lib/provider-stop";
import { COMPACTION_METHOD_HINT, compactionLine } from "./session-words";

const LINE = "flex flex-wrap items-baseline gap-x-2 py-1 text-meta text-text-3";

/** A compaction in the transcript: started, completed with its sizes, or failed with Retry. */
export function CompactionNode({
	event,
	onRetry,
}: {
	event: {
		phase: "started" | "completed" | "failed";
		method: CompactionMethod;
		before?: number;
		after?: number;
		instructions?: string;
		/** `summary`: what the fresh session was seeded with (#1166). */
		summary?: string;
		/** Why it failed, when the API said. */
		reason?: string;
	};
	onRetry?: () => void;
}) {
	return (
		<div
			className={LINE}
			data-testid="node-compaction"
			data-phase={event.phase}
		>
			<span
				className={event.phase === "failed" ? "text-danger" : "text-text-2"}
			>
				{compactionLine(event)}
			</span>
			{event.phase === "completed" && event.method !== "summary" && (
				<span data-testid="node-compaction-method">
					{COMPACTION_METHOD_HINT[event.method]}
				</span>
			)}
			{event.summary && (
				<details className="w-full" data-testid="node-compaction-summary">
					<summary className="cursor-pointer hover:text-text-2">
						Summary
					</summary>
					<pre className="m-0 mt-1 max-h-80 overflow-auto rounded-control bg-surface-1 px-3 py-2 font-mono text-mono whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">
						{event.summary}
					</pre>
				</details>
			)}
			{event.instructions && (
				<span className="min-w-0 truncate" data-testid="node-compaction-focus">
					Kept: {event.instructions}
				</span>
			)}
			{event.phase === "failed" && event.reason && <span>{event.reason}</span>}
			{event.phase === "failed" && onRetry && (
				<Button
					size="sm"
					variant="text"
					onClick={onRetry}
					data-testid="node-compaction-retry"
				>
					Retry
				</Button>
			)}
		</div>
	);
}

/** `usage_limit`, `resume_scheduled` and `resumed`, one line each. */
export function limitNodeLine(
	e:
		| { kind: "usage_limit"; agent: string; resetsAt?: string | null }
		| {
				kind: "resume_scheduled";
				at: string | null;
				attempt?: number;
				noReset?: boolean;
				gaveUp?: true;
		  }
		| { kind: "resumed"; reason: "limit_reset" | "idle_compact" | "wake" },
	clock: (at: string) => string = formatClock,
): string {
	switch (e.kind) {
		case "usage_limit":
			return e.resetsAt
				? `${e.agent} reached its usage limit · resets ${clock(e.resetsAt)}`
				: `${e.agent} reached its usage limit`;
		case "resume_scheduled":
			if (e.gaveUp || !e.at) return "Stopped trying to resume";
			return isNextTry(e)
				? `Trying again at ${clock(e.at)}${e.attempt && e.attempt > 1 ? ` (try ${e.attempt})` : ""}`
				: `Resumes at ${clock(e.at)}`;
		case "resumed":
			return e.reason === "limit_reset"
				? "Resumed after the limit reset"
				: e.reason === "idle_compact"
					? "Compacted while idle"
					: "Woke up";
	}
}

export function LimitNode({
	event,
}: {
	event: Parameters<typeof limitNodeLine>[0];
}) {
	return (
		<div className={LINE} data-testid={`node-${event.kind}`}>
			<span>{limitNodeLine(event)}</span>
		</div>
	);
}

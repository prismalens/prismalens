// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AskTime,
	askTime,
	type CanonicalEvent,
	isWorkflowLive,
	workedSeconds,
} from "@prismalens/contracts";

export type Timed = {
	status: string;
	startedAt?: string | Date | null;
	completedAt?: string | Date | null;
	createdAt: string | Date;
	updatedAt?: string | Date;
};

/**
 * Seconds a run has taken: ticking while live, frozen once it ended. The
 * time PrismaLens was off between a restart's stop and resume is left out (#1010 N5).
 */
export function runElapsed(
	run: Timed,
	now: number | null,
	events: ReadonlyArray<CanonicalEvent> = [],
	clock: "elapsed" | "work" = "elapsed",
): number {
	const start = new Date(run.startedAt ?? run.createdAt).getTime();
	const ended =
		run.completedAt ??
		(isWorkflowLive(run.status) ? null : (run.updatedAt ?? null));
	const end = ended ? new Date(ended).getTime() : (now ?? start);
	const waits: AskTime[] = [];
	for (const e of events) {
		const r = e.kind === "operator_message" ? e.via?.restart : undefined;
		if (r)
			waits.push(
				{ id: "restart", at: Date.parse(r.stoppedAt), open: true },
				{ id: "restart", at: Date.parse(r.resumedAt), open: false },
			);
		const wait = clock === "work" && askTime(e);
		if (wait) waits.push(wait);
	}
	return workedSeconds(start, end, waits);
}

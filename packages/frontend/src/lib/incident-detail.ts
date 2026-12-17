// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type IncidentWithRelations,
	isAlertFiring,
	isWorkflowLive,
} from "@prismalens/contracts";
import { isEvent } from "@/lib/trigger";

const HOUR = 3_600_000;
const time = (v: string | Date | null | undefined) =>
	v ? new Date(v).getTime() : Number.NaN;

export type Firing = "worse" | "steady" | "clear" | "none";

/** Firing alerts at `at`, from each alert's own start and end. */
function firingAt(incident: IncidentWithRelations, at: number): number {
	return (incident.alerts ?? []).filter((a) => {
		if (isEvent(a)) return false;
		const from = time(a.triggeredAt);
		const to = a.resolvedAt ? time(a.resolvedAt) : Number.POSITIVE_INFINITY;
		return from <= at && at < to;
	}).length;
}

/**
 * Whether the alerts are firing and which way they are going. Worse means
 * more alerts fire now than an hour ago, when some already fired: a new
 * incident's first alert is not a trend.
 */
export function firingOf(incident: IncidentWithRelations, now: number): Firing {
	const all = incident.alerts ?? [];
	if (incident.alertCount === 0 && all.length === 0) return "none";
	const alerts = all.filter((a) => !isEvent(a));
	if (all.length > 0 && alerts.length === 0) return "none";
	if (!alerts.some((a) => isAlertFiring(a.status))) return "clear";
	const before = firingAt(incident, now - HOUR);
	const current = firingAt(incident, now);
	return before > 0 && current > before ? "worse" : "steady";
}

/** What Merge into… does, said before it is confirmed (#673 w37). */
export function mergeSentence(
	source: Pick<IncidentWithRelations, "number" | "alertCount">,
	target: Pick<IncidentWithRelations, "number" | "investigations">,
	service?: string,
): string {
	const n = source.alertCount;
	const moves = n === 1 ? "1 alert moves" : `${n} alerts move`;
	const base = `Its ${moves} to INC-${target.number} and INC-${source.number} ends as merged. Its runs stay here.`;
	const run = target.investigations?.[0];
	if (!run || !isWorkflowLive(run.status)) return base;
	const repos = service ? `the ${service} repositories` : "their repositories";
	return `${base} INC-${target.number}'s working run keeps its workspace; the next run also clones ${repos}.`;
}

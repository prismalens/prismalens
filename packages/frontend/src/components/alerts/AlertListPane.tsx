// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ALERT_STATUS_LABEL,
	ALERT_STATUS_PHASE,
	type AlertStatus,
	type AlertWithRelations,
	isAlertFiring,
	SEVERITY_LABEL,
	type StatePhase,
} from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { LinkToProject } from "@/components/alerts/LinkToProject";
import { ListCard, ListGrid } from "@/components/kit/ListCard";
import { Mark } from "@/components/kit/Mark";
import { Mono } from "@/components/shared/Mono";
import { LaneHeader, useLaneFolded } from "@/components/shared/ServiceLanes";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { useListKeyboard } from "@/hooks/use-list-keyboard";

import { useLiveRefreshInterval } from "@/lib/api/live-refresh";
import { orpc } from "@/lib/api/orpc-client";
import { formatClock, formatDate } from "@/lib/format-time";
import { alertLanes } from "@/lib/service-lanes";
import { cn } from "@/lib/utils";
import type { AlertsSearch } from "@/routes/_authenticated/alerts/route";

export interface AlertListPaneProps {
	className?: string;
	whenEmpty?: ReactNode;
}

/** The list query from the frame's search. `unassigned` filters server-side (limit caps at 100). */
export function useAlertWindow() {
	const search: AlertsSearch =
		useSearch({ from: "/_authenticated/alerts", shouldThrow: false }) ?? {};
	return {
		search,
		listInput: {
			...(search.status && { status: search.status }),
			...(search.severity && { severity: search.severity }),
			...(search.tab === "unmapped" && { unassigned: true }),
			limit: 100,
		},
	};
}

const PHASE_ORDER: Record<StatePhase, number> = {
	new: 0,
	live: 1,
	watch: 2,
	done: 3,
	failed: 3,
	closed: 4,
};

/** Firing first, then in play, then ended; the API's order inside each group. */
export function orderAlerts(alerts: AlertWithRelations[]) {
	return [...alerts].sort(
		(a, b) =>
			PHASE_ORDER[ALERT_STATUS_PHASE[a.status]] -
			PHASE_ORDER[ALERT_STATUS_PHASE[b.status]],
	);
}

const GROUPS: {
	phase: (s: AlertStatus) => boolean;
	label: string;
	testId: string;
}[] = [
	{ phase: isAlertFiring, label: "Firing", testId: "group-firing" },
	{
		phase: (s) => !isAlertFiring(s),
		label: "Ended",
		testId: "group-ended",
	},
];

export function AlertListPane({ className, whenEmpty }: AlertListPaneProps) {
	const navigate = useNavigate();
	const { search, listInput } = useAlertWindow();
	const interval = useLiveRefreshInterval();
	const { data, isLoading, error, refetch } = useQuery({
		...orpc.alerts.list.queryOptions({ input: listInput }),
		refetchInterval: interval,
	});
	const alerts = data?.data ?? [];
	const rows = useMemo(() => orderAlerts(alerts), [alerts]);
	const empty = !isLoading && !(error && !data) && rows.length === 0;
	const unfiltered =
		!search.status && !search.severity && search.tab !== "unmapped";

	const { alertsGroupBy } = useLayoutPrefs();
	const grouped = alertsGroupBy === "service";
	const laneFolded = useLaneFolded("alerts");
	const lanes = useMemo(
		() =>
			grouped
				? alertLanes(rows).map((l) => ({ ...l, testId: "service-group" }))
				: GROUPS.map((g) => ({
						id: g.label,
						name: g.label,
						testId: g.testId,
						items: rows.filter((a) => g.phase(a.status as AlertStatus)),
					})).filter((g) => g.items.length > 0),
		[grouped, rows],
	);
	const [unfold, setUnfold] = useState(false);
	// On the page, repeats of one alert fold into its newest card as ×N (#1101).
	const folded = useMemo(
		() =>
			lanes.map((l) =>
				unfold
					? l.items.map((alert) => ({ alert, repeats: 0 }))
					: foldAlerts(l.items),
			),
		[lanes, unfold],
	);
	const foldedAway = folded.reduce(
		(n, l) => n + l.reduce((m, f) => m + f.repeats, 0),
		0,
	);
	const flat = useMemo(
		() =>
			lanes.flatMap((l, i) =>
				laneFolded(l.id) ? [] : (folded[i] ?? []).map((f) => f.alert),
			),
		[lanes, laneFolded, folded],
	);
	const { cursor, pointAt } = useListKeyboard(flat.length, (i) => {
		const row = flat[i];
		if (row?.incident)
			void navigate({ to: "/incidents/$id", params: { id: row.incident.id } });
	});

	const alertCard = (fold: FoldedAlert, index: number) => {
		const { alert } = fold;
		const incident = alert.incident;
		const n = fold.repeats + 1;
		return (
			<ListCard
				key={alert.id}
				testId="alert-row"
				title={alert.title}
				selected={cursor === index}
				icon={
					<Mark
						id="severity"
						state={alert.severity}
						word={SEVERITY_LABEL[alert.severity]}
					/>
				}
				link={
					incident
						? (title) => (
								<Link
									to="/incidents/$id"
									params={{ id: incident.id }}
									onMouseEnter={() => pointAt(index)}
									data-testid="alert-incident-link"
								>
									{title}
								</Link>
							)
						: undefined
				}
				meta={
					<span
						className="flex min-w-0 items-center gap-2.5"
						data-testid="alert-row-meta"
					>
						<Mark
							id="alert"
							state={alert.status}
							word={alertWord(alert.status as AlertStatus)}
						/>
						{n > 1 && (
							<Mark
								id="repeats"
								word={`${n} like this`}
								className="text-text-2"
								testId="alert-row-repeats"
							>
								×{n}
							</Mark>
						)}
						{alert.incident && (
							<Mono className="shrink-0 text-text-3">
								INC-{alert.incident.number}
							</Mono>
						)}
						<span className="min-w-0 truncate text-text-3">
							{alert.service
								? alert.service.displayName || alert.service.name
								: "No service"}
							, {when(alert)}
						</span>
					</span>
				}
				footer={
					alert.service ? undefined : <LinkToProject labels={alert.labels} />
				}
			/>
		);
	};

	let index = 0;
	return (
		<section
			className={cn("flex min-h-0 flex-col", className)}
			data-testid="alert-list-pane"
			aria-label="Alerts"
		>
			<div
				className="min-h-0 flex-1 overflow-y-auto px-2 pb-6 md:px-4"
				data-testid="alert-list"
			>
				{isLoading && <Loading className="px-4" />}
				{error && !data && (
					<Problem
						className="px-4"
						text="The alert list did not load."
						onRetry={() => void refetch()}
					/>
				)}
				{/* No alert at all: the page's own empty state says it once. */}
				{empty && (
					<Empty
						className="px-4"
						text="No alerts found."
						testId="alerts-empty-state"
					/>
				)}
				{unfiltered && empty && whenEmpty}
				{lanes.map((lane, i) => (
					<section
						key={lane.id}
						className="mt-2 flex flex-col gap-1"
						data-testid={lane.testId}
					>
						<LaneHeader
							view="alerts"
							id={lane.id}
							name={lane.name}
							count={lane.items.length}
							className="h-6 px-0 pt-0 pb-0"
						/>
						{!laneFolded(lane.id) && (
							<ListGrid label={lane.name} wide>
								{(folded[i] ?? []).map((f) => alertCard(f, index++))}
							</ListGrid>
						)}
					</section>
				))}
				{(foldedAway > 0 || unfold) && (
					<Button
						variant="text"
						size="sm"
						className="mt-1 text-accent"
						onClick={() => setUnfold((v) => !v)}
						aria-pressed={unfold}
						data-testid="alerts-unfold"
					>
						{unfold ? "Fold repeats" : `Show ${foldedAway} repeats`}
					</Button>
				)}
				{data?.pagination.hasMore && (
					<p className="px-4 py-2 text-meta text-text-3">
						The 100 newest in this window
					</p>
				)}
			</div>
		</section>
	);
}

/** One alert and how many older ones with the same title and service fold into it. */
interface FoldedAlert {
	alert: AlertWithRelations;
	repeats: number;
}

/** Repeats share a title less its `#N` counter and a service; the first (newest) stands for them. */
export function foldAlerts(
	alerts: readonly AlertWithRelations[],
): FoldedAlert[] {
	const by = new Map<string, FoldedAlert>();
	for (const alert of alerts) {
		const key = `${alert.title.replace(/\s*#\d+\b/g, "")}|${alert.service?.id ?? ""}|${alert.status}`;
		const hit = by.get(key);
		if (hit) hit.repeats += 1;
		else by.set(key, { alert, repeats: 0 });
	}
	return Array.from(by.values());
}

function when(alert: AlertWithRelations): string {
	return alert.status === "resolved" && alert.resolvedAt
		? `cleared ${dayOrClock(alertSince(alert))}`
		: dayOrClock(alertSince(alert));
}

/** Today an alert reads its clock time; older, its date. */
export function dayOrClock(at: string): string {
	const d = new Date(at);
	return d.toDateString() === new Date().toDateString()
		? formatClock(d)
		: formatDate(d);
}

/** When an alert's state began: a cleared alert's clear time, else its fire time (#673 walk 4). */
export function alertSince(alert: {
	status: AlertStatus;
	triggeredAt: string;
	resolvedAt?: string | null;
}): string {
	return alert.status === "resolved" && alert.resolvedAt
		? alert.resolvedAt
		: alert.triggeredAt;
}

/** The word an alert's state reads (look ruling §1.3): Triggered is Firing. */
export function alertWord(status: AlertStatus): string {
	return status === "triggered" ? "Firing" : ALERT_STATUS_LABEL[status];
}

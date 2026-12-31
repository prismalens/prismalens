// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { SchedulePage } from "@/components/schedules/SchedulePage";
import {
	ofSchedule,
	ofThreadSchedule,
	type Scheduled,
} from "@/components/schedules/scheduled";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { usePageTitle } from "@/hooks/use-page-title";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import { getErrorMessage } from "@/lib/get-error-message";

export const Route = createFileRoute("/_authenticated/schedules/$id")({
	component: ScheduleRoute,
});

/** A schedule by its id, of either kind (#979). */
function ScheduleRoute() {
	const { id } = Route.useParams();
	const { data, isLoading, error, refetch } = useSchedules();
	const fresh = data?.schedules.find((s) => s.id === id);
	const inThread = data?.inThreads.find((s) => s.job.id === id);
	const now = fresh
		? ofSchedule(fresh)
		: inThread
			? ofThreadSchedule(inThread)
			: null;
	// Its own dialog may delete or move it before leaving; under an open one the page keeps what it showed.
	const [asking, setAsking] = useState(false);
	const shown = useRef<Scheduled | null>(null);
	if (now) shown.current = now;
	const s = now ?? (asking && shown.current?.id === id ? shown.current : null);
	usePageTitle(s?.name ?? "Schedule");
	return (
		<div className="h-full overflow-y-auto bg-canvas pr-4 pb-12 pl-[calc(1rem+var(--page-shift))]">
			<div className="mx-auto max-w-(--lane-w)">
				{s && data ? (
					<SchedulePage
						key={id}
						s={s}
						canEdit={data.canEdit}
						onAsking={setAsking}
					/>
				) : isLoading ? (
					<Loading />
				) : error ? (
					<Problem
						text={getErrorMessage(error)}
						onRetry={() => void refetch()}
					/>
				) : (
					<NotFound
						text="This schedule no longer exists."
						back={
							<Link to="/settings" search={{ tab: "triggers" }}>
								Schedules
							</Link>
						}
					/>
				)}
			</div>
		</div>
	);
}

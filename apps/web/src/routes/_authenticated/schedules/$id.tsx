// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { HostOnlyNote } from "@/components/schedules/HostOnlyNote";
import { ScheduleDialog } from "@/components/schedules/ScheduleDialog";
import {
	Facts,
	LatestNote,
	Note,
	ScheduleHeader,
	TickRow,
} from "@/components/schedules/ScheduleParts";
import { whenText } from "@/components/schedules/schedule-time";
import { useOlderTicks } from "@/components/schedules/use-older-ticks";
import { Confirm } from "@/components/shared/Confirm";
import { SectionTitle } from "@/components/shared/SettingRow";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import {
	scheduleKey,
	useDeleteSchedule,
	useRunScheduleNow,
	useSchedule,
	useSetScheduleEnabled,
} from "@/lib/api/hooks/use-schedules-orpc";
import {
	useThreadAskState,
	useThreadStatuses,
} from "@/lib/api/hooks/use-threads-orpc";
import { notice } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { runStatusInfo } from "@/lib/thread-status";

export const Route = createFileRoute("/_authenticated/schedules/$id")({
	component: SchedulePage,
});

/** Each schedule gets its own page, so a late refusal still names the one it was pressed on. */
function SchedulePage() {
	const { id } = Route.useParams();
	return <ScheduleHistoryPage key={id} id={id} />;
}

/** A schedule and every slot it decided, each linking to its run (#979). */
function ScheduleHistoryPage({ id }: { id: string }) {
	const { data, isLoading, error, refetch } = useSchedule(id);
	const navigate = useNavigate();
	const runNow = useRunScheduleNow((e) =>
		notice({
			key: scheduleKey(id, "run"),
			title: `Run not started: ${data?.schedule.name}`,
			description: getErrorMessage(e),
			variant: "destructive",
		}),
	);
	const toggle = useSetScheduleEnabled((e) =>
		notice({
			key: scheduleKey(id, "enabled"),
			title: `Schedule not updated: ${data?.schedule.name}`,
			description: getErrorMessage(e),
			variant: "destructive",
		}),
	);
	const remove = useDeleteSchedule();
	const [editing, setEditing] = useState(false);
	const [duplicating, setDuplicating] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const older = useOlderTicks(id, (e) =>
		notice({
			key: scheduleKey(id, "older"),
			title: `Could not load older runs: ${data?.schedule.name}`,
			description: getErrorMessage(e),
			variant: "destructive",
		}),
	);
	usePageTitle(data?.schedule.name ?? "Schedule");

	const runStatuses = useThreadStatuses(
		[...(data?.ticks ?? []), ...older.ticks].flatMap((t) =>
			t.run ? [t.run.id] : [],
		),
	);
	const { statusFor } = useThreadAskState();
	if (isLoading) return <Loading />;
	if (error && !data) {
		const missing = (error as { code?: string }).code === "NOT_FOUND";
		return missing ? (
			<NotFound
				text="This schedule no longer exists."
				back={
					<Link to="/settings" search={{ tab: "triggers" }}>
						Triggers
					</Link>
				}
			/>
		) : (
			<Problem text={getErrorMessage(error)} onRetry={() => void refetch()} />
		);
	}
	if (!data) return null;
	const { schedule: s, ticks, canEdit, hostName } = data;
	const headerCtx = {
		href: `${window.location.origin}/schedules/${s.id}`,
		open: () => {},
		runNow: () => start(),
		setEnabled: (enabled: boolean) => toggle.mutate({ id: s.id, enabled }),
		edit: () => setEditing(true),
		duplicate: () => setDuplicating(true),
		remove: () => setDeleting(true),
		facts: {
			is: {
				enabled: s.enabled,
				editable: !!canEdit,
				busy: runNow.isPending || toggle.isPending || !!s.liveRunId,
				page: true,
			},
		},
	};
	const latest = ticks[0];
	const start = () => runNow.mutate({ id: s.id });

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="min-h-0 flex-1 overflow-y-auto pr-4 pb-6 pl-[calc(1rem+var(--page-shift))]">
				<div className="mx-auto grid max-w-(--lane-w) gap-5 @container">
					<ScheduleHeader
						name={s.name}
						ctx={headerCtx}
						canEdit={!!canEdit}
						running={runNow.isPending || !!s.liveRunId}
					/>
					{!canEdit && <HostOnlyNote hostName={hostName} />}
					{!s.enabled && s.pausedReason && (
						<Note tone="warn" icon={<TriangleAlert />}>
							{s.pausedReason}
						</Note>
					)}
					{latest && (
						<LatestNote
							tick={latest}
							schedule={s}
							canEdit={canEdit}
							onRun={start}
						/>
					)}
					<Facts schedule={s} />
					<section>
						<SectionTitle>Runs</SectionTitle>
						{ticks.length === 0 ? (
							<p className="pt-2 text-body text-text-3">
								No runs yet. The first is{" "}
								{whenText(s.nextRunAt) || "when you resume it"}.
							</p>
						) : (
							<div className="flex flex-col" data-testid="schedule-ticks">
								{[...ticks, ...older.ticks].map((t) => (
									<TickRow
										key={t.id}
										tick={t}
										info={
											t.run
												? statusFor(
														t.run.id,
														runStatuses.data?.statuses[t.run.id] ??
															runStatusInfo(t.run.status),
													)
												: undefined
										}
									/>
								))}
							</div>
						)}
						{!older.done && (older.cursor ?? data.nextCursor) && (
							<Button
								variant="ghost"
								className="mt-2"
								disabled={older.loading}
								onClick={() => older.more(older.cursor ?? data.nextCursor)}
							>
								Show older runs
							</Button>
						)}
					</section>
				</div>
			</div>

			{canEdit && (
				<>
					<ScheduleDialog
						open={editing}
						onOpenChange={setEditing}
						editing={s}
						canSetHostZone
					/>
					<ScheduleDialog
						open={duplicating}
						onOpenChange={setDuplicating}
						copyOf={s}
						canSetHostZone
					/>
					<Confirm
						open={deleting}
						onOpenChange={setDeleting}
						title={`Delete ${s.name}?`}
						description="Its runs stay where they are. Nothing runs on this schedule again."
						confirmLabel="Delete"
						onConfirm={async () => {
							await remove.mutateAsync({ id: s.id });
							await navigate({ to: "/schedules" });
						}}
					/>
				</>
			)}
		</div>
	);
}

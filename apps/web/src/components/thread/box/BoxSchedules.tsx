// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Cron words load late and are read from outside React: compiled, the raw expression can stay.

import type { CronJob, ThreadContext } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { Text } from "@/components/kit/Text";
import { Arrive } from "@/components/shared/Stay";
import { useNow } from "@/hooks/use-now";
import { useOperator } from "@/hooks/use-operator";
import type { useThreadJobs } from "@/lib/api/hooks/use-scheduled-orpc";
import { formatClock, formatDate, formatDateTime } from "@/lib/format-time";
import { lazyPart } from "@/lib/lazy";
import { recurrenceLine } from "@/lib/recurrence";
import { cronWords, useCronWords } from "@/lib/thread-status";
import { BoxAct, BoxRow, BoxUnread } from "./BoxRow";
import type { useKeptRows } from "./turn-rows";

// Nothing stands in while its code loads: a line here would push what is drawn.
const Confirm = lazyPart(() =>
	import("@/components/shared/Confirm").then((m) => m.Confirm),
);

/** "next 09:00" today, its day after it; none planned says so. */
export function nextWord(at: string | null, now: number): string {
	if (!at) return "no next run";
	const next = new Date(at);
	const today = next.toDateString() === new Date(now).toDateString();
	return `next ${today ? formatClock(next) : formatDate(next)}`;
}

/** One row for the schedule whose runs this thread holds, and one per timed job set on it. */
export function ScheduleRows({
	actions,
	context,
	kept: jobs,
}: {
	actions: ReturnType<typeof useThreadJobs>;
	context: ThreadContext;
	kept: ReturnType<typeof useKeptRows<CronJob>>;
}) {
	const cron = actions.list;
	const now = useNow(60_000) ?? Date.now();
	const own = context.kind === "schedule" ? context.schedule : null;
	useCronWords();
	return (
		<>
			{own && (
				<Line
					name={own.name}
					repeats={recurrenceLine(own.recurrence, (expr) => cronWords(expr))}
					next={own.nextRunAt}
					now={now}
					scheduleId={own.id}
				/>
			)}
			{jobs.rows.map(({ row: j, here }) => (
				<Arrive key={j.id}>
					{here ? (
						<JobRow
							job={j}
							now={now}
							actions={actions}
							onRemove={() => jobs.drop(j.id)}
						/>
					) : (
						<BoxRow
							id="schedule"
							icon={CalendarClock}
							label={j.name}
							value="Ended"
							hint={j.name}
							quiet
						/>
					)}
				</Arrive>
			))}
			{cron.isError && !cron.data && (
				<BoxUnread
					id="schedule-unread"
					icon={CalendarClock}
					what="Schedules"
					onRetry={() => void cron.refetch()}
				/>
			)}
		</>
	);
}

/** The name keeps its place; how it repeats gives way first. */
const label = (name: string, repeats: string) => (
	<>
		<Text overflow="truncate" told className="max-w-[60%] shrink-0">
			{name}
		</Text>
		<span className="flex min-w-0 text-text-3">
			<Text overflow="truncate" told>
				{`· ${repeats}`}
			</Text>
		</span>
	</>
);
const nextRun = (at: string) => `Next run ${formatDateTime(at)}`;

/** The schedule whose run this thread is; its page lists every run. */
function Line({
	name,
	repeats,
	next,
	now,
	scheduleId,
}: {
	name: string;
	repeats: string;
	next: string | null;
	now: number;
	scheduleId: string | null;
}) {
	return (
		<BoxRow
			id="schedule"
			factId="schedule"
			part="schedule"
			is="on"
			icon={CalendarClock}
			label={label(name, repeats)}
			value={nextWord(next, now)}
			hint={`${name} · ${repeats}`}
			meta={next ? nextRun(next) : "No next run"}
			link={
				scheduleId
					? (line) => (
							<Link to="/schedules/$id" params={{ id: scheduleId }} {...line} />
						)
					: undefined
			}
		/>
	);
}

/** What a pause leaves in place of the next run, and what lifts it. */
const PAUSED = {
	stopped: {
		meta: "Paused when the thread was stopped",
		hint: "Resume the schedules the stop paused on this thread",
	},
	paused: { meta: "Paused, so no next run", hint: null },
} as const;

/** A timed job on this thread: Resume beside a paused one, what it says and Delete behind it. */
function JobRow({
	job: j,
	now,
	actions,
	onRemove,
}: {
	job: CronJob;
	now: number;
	actions: ReturnType<typeof useThreadJobs>;
	/** The person deletes it, so its row goes at once. */
	onRemove: () => void;
}) {
	const { canOperate } = useOperator();
	const paused = j.paused && PAUSED[j.paused];
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState(false);
	const repeats = !j.recurring
		? "Once"
		: j.recurrence
			? recurrenceLine(j.recurrence, (expr) => cronWords(expr))
			: "Its saved times can't be read";
	return (
		<>
			<BoxRow
				id="schedule"
				factId="schedule"
				part="schedule"
				is={paused ? "paused" : "on"}
				icon={CalendarClock}
				label={j.name}
				value={paused ? "Paused" : nextWord(j.next, now)}
				hint={`${j.name} · ${repeats}`}
				meta={paused ? paused.meta : j.next ? nextRun(j.next) : "No next run"}
				open={open}
				onOpen={() => setOpen((o) => !o)}
				act={
					paused &&
					canOperate && (
						<BoxAct
							label="Resume"
							hint={paused.hint ?? `Resume ${j.name}`}
							off={actions.resuming}
							testId="details-job-resume"
							onSelect={() =>
								j.paused === "stopped"
									? actions.resumeStopped()
									: actions.resume(j.id)
							}
						/>
					)
				}
			>
				<div
					className="flex flex-col gap-1 py-1 pr-2 pl-8"
					data-testid="details-job-more"
				>
					<p className="m-0 text-meta text-text-3">{repeats}</p>
					<p className="m-0 line-clamp-4 text-meta break-words text-text-2">
						{j.prompt}
					</p>
					<div className="-ml-2 flex">
						<BoxAct
							label="Delete"
							hint={`Delete ${j.name}`}
							tone="danger"
							testId="details-job-delete"
							onSelect={() => setAsking(true)}
						/>
					</div>
				</div>
			</BoxRow>
			{asking && (
				<Confirm
					open={asking}
					onOpenChange={setAsking}
					title={`Delete "${j.name}"?`}
					description="It never runs again. The thread and its messages stay."
					tone="danger"
					confirmLabel="Delete job"
					onConfirm={() => {
						onRemove();
						return actions.remove(j.id);
					}}
				/>
			)}
		</>
	);
}

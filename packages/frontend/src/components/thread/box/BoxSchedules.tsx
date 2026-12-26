// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CronJob, ThreadContext } from "@prismalens/contracts";
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { Text } from "@/components/kit/Text";
import { Arrive } from "@/components/shared/Stay";
import { useNow } from "@/hooks/use-now";
import type { useThreadJobs } from "@/lib/api/hooks/use-scheduled-orpc";
import { lazyPart } from "@/lib/lazy";
import { recurrenceLine } from "@/lib/recurrence";
import { cronWords, useCronWords } from "@/lib/thread-status";
import { BoxAct, BoxRow, BoxUnread } from "./BoxRow";
import type { useKeptRows } from "./turn-rows";

// Nothing stands in while its code loads: a line here would push what is drawn.
const Confirm = lazyPart(() =>
	import("@/components/shared/Confirm").then((m) => m.Confirm),
);

const TIME = new Intl.DateTimeFormat(undefined, {
	hour: "numeric",
	minute: "2-digit",
});
const DAY = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
});

/** "next 09:00" today, "next Dec 26" after it; none planned says so. */
export function nextWord(at: string | null, now: number): string {
	if (!at) return "no next run";
	const next = new Date(at);
	const today = next.toDateString() === new Date(now).toDateString();
	return `next ${(today ? TIME : DAY).format(next)}`;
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
const nextRun = (at: string) =>
	`Next run ${DAY.format(new Date(at))}, ${TIME.format(new Date(at))}`;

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
					? { to: "/schedules/$id", params: { id: scheduleId } }
					: undefined
			}
		/>
	);
}

/** A timed job on this thread: Pause or Resume beside it, what it says and Delete behind it. */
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
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState(false);
	const repeats = j.recurring ? cronWords(j.schedule) : "Once";
	const stopped = j.paused === "stopped";
	const held = stopped
		? "Resume it first: the thread was stopped"
		: j.pending
			? "A run is already waiting for the thread"
			: null;
	return (
		<>
			<BoxRow
				id="schedule"
				factId="schedule"
				part="schedule"
				is={j.paused ? "paused" : "on"}
				icon={CalendarClock}
				label={j.name}
				value={j.paused ? "Paused" : nextWord(j.next, now)}
				hint={`${j.name} · ${repeats}`}
				meta={
					j.next
						? nextRun(j.next)
						: stopped
							? "Paused when the thread was stopped"
							: j.paused
								? "Paused, so no next run"
								: "No next run"
				}
				open={open}
				onOpen={() => setOpen((o) => !o)}
				act={
					(j.paused || j.next) && (
						<BoxAct
							label={j.paused ? "Resume" : "Pause"}
							hint={
								stopped
									? "Resume everything the stop paused on this thread"
									: `${j.paused ? "Resume" : "Pause"} ${j.name}`
							}
							off={actions.busy}
							testId="details-job-pause"
							onSelect={() =>
								stopped
									? actions.resumeStopped()
									: actions.pause(j.id, !j.paused)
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
							label="Run now"
							hint={held ?? `Run now: send ${j.name} to the agent once`}
							off={!!held || actions.busy}
							testId="details-job-run"
							onSelect={() => actions.run(j.id)}
						/>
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

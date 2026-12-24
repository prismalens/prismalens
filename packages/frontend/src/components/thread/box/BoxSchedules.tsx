// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { useNow } from "@/hooks/use-now";
import { orpc } from "@/lib/api/orpc-client";
import { recurrenceLine } from "@/lib/recurrence";
import { cronWords, loadCronWords } from "@/lib/thread-status";
import { BoxRow, BoxUnread, BoxWait } from "./BoxRow";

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

/** One row for the schedule whose runs this thread holds, and one per timer its agent set here. */
export function ScheduleRows({
	threadId,
	context,
}: {
	threadId: string;
	context: ThreadContext;
}) {
	const cron = useQuery(
		orpc.threads.cron.queryOptions({ input: { id: threadId } }),
	);
	const now = useNow(60_000) ?? Date.now();
	const jobs = cron.data?.jobs ?? [];
	const own = context.kind === "schedule" ? context.schedule : null;
	const worded = jobs.length > 0 || own?.recurrence?.type === "cron";
	const [, setWords] = useState(false);
	useEffect(() => {
		if (!worded) return;
		let here = true;
		void loadCronWords().then(
			() => here && setWords(true),
			() => {},
		);
		return () => {
			here = false;
		};
	}, [worded]);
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
			{jobs.map((j) => (
				<Line
					key={j.id}
					name={j.name}
					repeats={j.recurring ? cronWords(j.schedule) : "Once"}
					next={j.next}
					paused={!!j.paused}
					now={now}
				/>
			))}
			{cron.isError && !cron.data ? (
				<BoxUnread
					id="schedule-unread"
					icon={CalendarClock}
					what="Schedules"
					onRetry={() => void cron.refetch()}
				/>
			) : !cron.data ? (
				!own && <BoxWait icon={CalendarClock} />
			) : (
				!own &&
				!jobs.length && (
					<BoxRow
						id="schedule"
						icon={CalendarClock}
						label="No schedule"
						quiet
					/>
				)
			)}
		</>
	);
}

function Line({
	name,
	repeats,
	next,
	paused = false,
	now,
	scheduleId,
}: {
	name: string;
	repeats: string;
	next: string | null;
	/** Stopped with the thread or switched off: it runs again only once a person resumes it. */
	paused?: boolean;
	now: number;
	/** Its page lists every run; a timer an agent set has none. */
	scheduleId?: string | null;
}) {
	const when = paused ? "Paused" : nextWord(next, now);
	return (
		<BoxRow
			id="schedule"
			factId="schedule"
			icon={CalendarClock}
			label={
				<>
					<span className="max-w-[60%] shrink-0 truncate">{name}</span>
					<span className="min-w-0 truncate text-text-3">· {repeats}</span>
				</>
			}
			value={when}
			hint={`${name} · ${repeats}`}
			meta={
				next
					? `Next run ${DAY.format(new Date(next))}, ${TIME.format(new Date(next))}`
					: paused
						? "Paused, so no next run"
						: "No next run"
			}
			link={
				scheduleId
					? { to: "/schedules/$id", params: { id: scheduleId } }
					: undefined
			}
		/>
	);
}

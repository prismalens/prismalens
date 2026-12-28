// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ScheduleMessage } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Text } from "@/components/kit/Text";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	useSentDay,
	useSentMessages,
} from "@/lib/api/hooks/use-schedules-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { clock, dayText } from "./schedule-time";

/** The viewer's day of a time, as the server names days: YYYY-MM-DD. */
const dayOf = (iso: string) => {
	const d = new Date(iso);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const heading = (day: string) => dayText(`${day}T12:00:00`);

function byDay(messages: ScheduleMessage[]) {
	const days = new Map<string, ScheduleMessage[]>();
	for (const m of messages) {
		const day = dayOf(m.at);
		days.set(day, [...(days.get(day) ?? []), m]);
	}
	return days;
}

/** What a schedule sent that still exists, by day: when, then the reply's first line or the thread it started. */
export function SentHistory({
	id,
	threadId,
}: {
	id: string;
	/** The one thread it messages; null: each message started a thread. */
	threadId: string | null;
}) {
	const read = useSentMessages(id, threadId);
	if (read.isPending) return <Loading />;
	if (!read.data)
		return (
			<Problem
				text={getErrorMessage(read.error)}
				onRetry={() => void read.refetch()}
			/>
		);
	const { messages, nextCursor, older } = read.data;
	const shown = byDay(messages);
	const hidden = new Map(older?.days.map((d) => [d.day, d.count]));
	// Newest first: YYYY-MM-DD sorts as time does.
	const days = [...new Set([...shown.keys(), ...hidden.keys()])]
		.sort()
		.reverse();
	if (days.length === 0)
		return <Empty testId="schedule-sent-none" text="Nothing sent yet" />;
	return (
		<div data-testid="schedule-sent">
			{days.map((day) => {
				const rows = shown.get(day) ?? [];
				return (
					<Day key={day} day={day} sent={rows} opened={threadId === null}>
						{hidden.has(day) && (
							<Rest
								id={id}
								threadId={threadId}
								day={day}
								count={hidden.get(day) as number}
								// A day partly shown goes on from where the first page stopped.
								from={rows.length ? nextCursor : null}
								partly={rows.length > 0}
							/>
						)}
					</Day>
				);
			})}
		</div>
	);
}

/** Messages by day, in the order given; `opened`: each started a thread of its own. */
export function SentDays({
	messages,
	opened,
}: {
	messages: ScheduleMessage[];
	opened: boolean;
}) {
	return [...byDay(messages)].map(([day, sent]) => (
		<Day key={day} day={day} sent={sent} opened={opened} />
	));
}

function Day({
	day,
	sent,
	opened,
	children,
}: {
	day: string;
	sent: ScheduleMessage[];
	opened: boolean;
	children?: ReactNode;
}) {
	return (
		<section
			aria-label={heading(day)}
			className="grid gap-x-4 pt-3 sm:grid-cols-[6.5rem_minmax(0,1fr)]"
		>
			<h3 className="m-0 text-meta leading-7 font-normal text-text-3">
				{heading(day)}
			</h3>
			<div className="min-w-0">
				{sent.length > 0 && <Rows sent={sent} opened={opened} />}
				{children}
			</div>
		</section>
	);
}

function Rows({ sent, opened }: { sent: ScheduleMessage[]; opened: boolean }) {
	return (
		<ul className="m-0 -mx-2 list-none p-0">
			{sent.map((m) => (
				<li key={`${m.threadId}:${m.key ?? m.at}`}>
					<SentRow m={m} opened={opened} />
				</li>
			))}
		</ul>
	);
}

interface RestProps {
	id: string;
	threadId: string | null;
	day: string;
	count: number;
	from: string | null;
	partly: boolean;
}

/** What is left of a day, as one line with its count; it opens in place, so nothing above it moves. */
function Rest(props: RestProps) {
	const [open, setOpen] = useState(false);
	if (open) return <Opened {...props} />;
	const { count, partly } = props;
	const what = partly ? "earlier" : count === 1 ? "message" : "messages";
	return (
		<Button
			variant="text"
			aria-expanded={false}
			className="-ml-2.5 max-sm:h-11"
			onClick={() => setOpen(true)}
			data-testid="schedule-sent-rest"
		>
			{count} {what}
			<ChevronRight aria-hidden className="size-3.5 text-text-3" />
		</Button>
	);
}

function Opened({ id, threadId, day, from }: RestProps) {
	const read = useSentDay(id, threadId, day, from);
	const sent = read.data?.pages.flatMap((p) => p.messages) ?? [];
	return (
		<>
			<Rows sent={sent} opened={threadId === null} />
			{read.isPending && <Loading rows={1} />}
			{read.isError && (
				<Problem
					text={getErrorMessage(read.error)}
					onRetry={() =>
						void (read.data ? read.fetchNextPage() : read.refetch())
					}
				/>
			)}
			{read.hasNextPage && !read.isError && (
				<Button
					variant="text"
					className="-ml-2.5 max-sm:h-11"
					disabled={read.isFetchingNextPage}
					onClick={() => void read.fetchNextPage()}
				>
					Show older
				</Button>
			)}
		</>
	);
}

/** The thread says how it went; the row only opens it, at the message. */
function SentRow({ m, opened }: { m: ScheduleMessage; opened: boolean }) {
	const at = clock(m.at);
	const says = opened ? m.title?.trim() || "New thread" : m.reply;
	return (
		<Link
			to="/threads/$id"
			params={{ id: m.threadId }}
			{...(m.key ? { hash: `item-${m.key}` } : {})}
			aria-label={says ? undefined : `Open the ${at} message, no reply yet`}
			className="group/sent grid min-h-7 w-full grid-cols-[3.25rem_minmax(0,1fr)] items-center rounded-control px-2 text-left text-body hover:bg-row-hover max-sm:min-h-11 touch:min-h-11"
			data-testid="schedule-sent-row"
		>
			<span className="text-text-3 tabular-nums">{at}</span>
			<Text
				overflow="truncate"
				className={
					opened ? "text-accent group-hover/sent:underline" : "text-text-1"
				}
			>
				{says ?? ""}
			</Text>
		</Link>
	);
}

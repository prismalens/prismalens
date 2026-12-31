// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ScheduleMessage } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { Text } from "@/components/kit/Text";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useSentMessages } from "@/lib/api/hooks/use-schedules-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { clock, dayText } from "./schedule-time";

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
	const sent = read.data.pages.flatMap((p) => p.messages);
	if (sent.length === 0)
		return <Empty testId="schedule-sent-none" text="Nothing sent yet" />;
	return (
		<div data-testid="schedule-sent">
			<SentDays messages={sent} opened={threadId === null} />
			{read.hasNextPage && (
				<Button
					variant="text"
					className="mt-2 -ml-2.5 max-sm:h-11"
					disabled={read.isFetchingNextPage}
					onClick={() => void read.fetchNextPage()}
				>
					Show older
				</Button>
			)}
			{read.isFetchNextPageError && (
				<Problem
					text={getErrorMessage(read.error)}
					onRetry={() => void read.fetchNextPage()}
				/>
			)}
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
	const days = new Map<string, ScheduleMessage[]>();
	for (const m of messages) {
		const day = dayText(m.at);
		days.set(day, [...(days.get(day) ?? []), m]);
	}
	return [...days].map(([day, sent]) => (
		<section
			key={day}
			aria-label={day}
			className="grid gap-x-4 pt-3 sm:grid-cols-[6.5rem_minmax(0,1fr)]"
		>
			<h3 className="m-0 text-meta leading-7 font-normal text-text-3">{day}</h3>
			<ul className="m-0 -mx-2 list-none p-0">
				{sent.map((m) => (
					<li key={`${m.threadId}:${m.key ?? m.at}`}>
						<SentRow m={m} opened={opened} />
					</li>
				))}
			</ul>
		</section>
	));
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
			{says && (
				<Text
					overflow="truncate"
					className={
						opened ? "text-accent group-hover/sent:underline" : "text-text-1"
					}
				>
					{says}
				</Text>
			)}
		</Link>
	);
}

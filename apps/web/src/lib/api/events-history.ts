// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import type { QueryClient } from "@tanstack/react-query";
import { type AnyHost, hostSession } from "@/lib/host/session";
import { orpc } from "./orpc-client";

const EVENTS_PAGE_LIMIT = 200;

export const eventsKey = (id: string) =>
	orpc.threadRuns.getEvents.key({ input: { id } });

/** Every stored event after `cursor`, page by page (the endpoint caps a page at 200). */
export async function fetchEventsAfter(
	host: AnyHost,
	threadId: string,
	cursor: number | undefined,
): Promise<CanonicalEvent[]> {
	const { client } = hostSession(host);
	const events: CanonicalEvent[] = [];
	for (;;) {
		const page = await client.threadRuns.getEvents({
			id: threadId,
			cursor,
			limit: EVENTS_PAGE_LIMIT,
		});
		events.push(...page.events);
		if (page.nextCursor === null) break;
		cursor = page.nextCursor;
	}
	return events;
}

/** The history query `useThreadEventsHistory` reads, started before its view mounts. */
export function prefetchEventsHistory(
	queryClient: QueryClient,
	threadId: string,
): Promise<void> {
	return queryClient.prefetchQuery({
		queryKey: eventsKey(threadId),
		queryFn: () => fetchEventsAfter(queryClient, threadId, undefined),
		staleTime: Number.POSITIVE_INFINITY,
	});
}

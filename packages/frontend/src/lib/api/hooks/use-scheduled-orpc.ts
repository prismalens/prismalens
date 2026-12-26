// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwnError } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

/**
 * Continue for what a Stop held on the thread: its waiting messages, jobs, wakes and pull request
 * updates. `since` names the hold that was on screen, so a late press never releases a newer one.
 */
export function useResumeLine(threadId: string, ownError?: OwnError) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (hold?: { since: string }) =>
			orpc.threads.resumeScheduled.call({ id: threadId, ...hold }),
		meta: { ownError },
		// Pending until the line is read again, so a second press finds nothing to do.
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
				queryClient.invalidateQueries({ queryKey: orpc.prSubscriptions.key() }),
				queryClient.invalidateQueries({
					queryKey: orpc.investigations.line.key(),
				}),
			]),
	});
}

/** What will start a turn on the thread by itself, and Continue for what a Stop held; null reads nothing. */
export function useScheduledItems(threadId: string | null) {
	const id = threadId ?? "";
	const { data } = useQuery({
		...orpc.threads.scheduled.queryOptions({ input: { id } }),
		enabled: !!threadId,
	});
	const resume = useResumeLine(id, "The heading over the messages says why");
	return { items: data?.items ?? [], stopped: data?.stopped ?? 0, resume };
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { stoppedLine } from "../../stopped-items";
import { orpc } from "../orpc-client";

/** What will start a turn on the thread by itself, and Resume for what a Stop paused; null reads nothing. */
export function useScheduledItems(threadId: string | null) {
	const queryClient = useQueryClient();
	const id = threadId ?? "";
	const { data } = useQuery({
		...orpc.threads.scheduled.queryOptions({ input: { id } }),
		enabled: !!threadId,
	});
	const resume = useMutation({
		mutationFn: () => orpc.threads.resumeScheduled.call({ id }),
		meta: { ownError: "The paused schedules dock shows it" },
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
				queryClient.invalidateQueries({ queryKey: orpc.prSubscriptions.key() }),
			]),
	});
	const items = data?.items ?? [];
	return { items, stopped: stoppedLine(items), resume };
}

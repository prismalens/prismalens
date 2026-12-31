// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";

/** The timed jobs a thread's agent or person set on it, and Delete for one. */
export function useThreadJobs(threadId: string) {
	const queryClient = useQueryClient();
	const down = useLiveRefreshInterval() !== false;
	const list = useQuery({
		...orpc.threads.cron.queryOptions({ input: { id: threadId } }),
		refetchInterval: down ? 10_000 : false,
	});
	const remove = useMutation(
		orpc.threads.deleteCron.mutationOptions({
			meta: { ownError: "The confirm that asked for it" },
			onSettled: () =>
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
		}),
	);
	return {
		list,
		remove: (jobId: string) => remove.mutateAsync({ id: threadId, jobId }),
	};
}

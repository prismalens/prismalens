// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { stoppedLine } from "../../stopped-items";
import { useLiveRefreshInterval } from "../live-refresh";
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
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
				queryClient.invalidateQueries({ queryKey: orpc.prSubscriptions.key() }),
			]),
	});
	const items = data?.items ?? [];
	return { items, stopped: stoppedLine(items), resume };
}

/** The timed jobs a thread's agent or person set on it, with Resume and Delete. */
export function useThreadJobs(threadId: string) {
	const queryClient = useQueryClient();
	const down = useLiveRefreshInterval() !== false;
	const list = useQuery({
		...orpc.threads.cron.queryOptions({ input: { id: threadId } }),
		refetchInterval: down ? 10_000 : false,
	});
	const resume = useMutation(
		orpc.threads.updateCron.mutationOptions({
			onSettled: () =>
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
		}),
	);
	const resumeStopped = useMutation(
		orpc.threads.resumeScheduled.mutationOptions({
			onSettled: () =>
				Promise.all([
					queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
					queryClient.invalidateQueries({
						queryKey: orpc.prSubscriptions.key(),
					}),
				]),
		}),
	);
	const remove = useMutation(
		orpc.threads.deleteCron.mutationOptions({
			meta: { ownError: "The confirm that asked for it" },
			onSettled: () =>
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
		}),
	);
	return {
		list,
		resuming: resume.isPending || resumeStopped.isPending,
		/** One job its person switched off. */
		resume: (jobId: string) =>
			resume.mutate({ id: threadId, jobId, paused: false }),
		/** Everything a Stop paused on the thread comes back together. */
		resumeStopped: () => resumeStopped.mutate({ id: threadId }),
		remove: (jobId: string) => remove.mutateAsync({ id: threadId, jobId }),
	};
}

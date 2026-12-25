// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwnError } from "@/lib/save-errors";
import { useLiveRefreshInterval } from "../live-refresh";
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

/** The timed jobs a thread's agent or person set on it, and what a person does with one. */
export function useThreadJobs(threadId: string) {
	const queryClient = useQueryClient();
	const down = useLiveRefreshInterval() !== false;
	const list = useQuery({
		...orpc.threads.cron.queryOptions({ input: { id: threadId } }),
		refetchInterval: down ? 10_000 : false,
	});
	const onSettled = () =>
		queryClient.invalidateQueries({ queryKey: orpc.threads.key() });
	const update = useMutation(
		orpc.threads.updateCron.mutationOptions({ onSettled }),
	);
	const run = useMutation(orpc.threads.runCron.mutationOptions({ onSettled }));
	const remove = useMutation(
		orpc.threads.deleteCron.mutationOptions({
			meta: { ownError: "The confirm that asked for it" },
			onSettled,
		}),
	);
	const resumeStopped = useMutation(
		orpc.threads.resumeScheduled.mutationOptions({ onSettled }),
	);
	return {
		list,
		busy: update.isPending || run.isPending || resumeStopped.isPending,
		pause: (jobId: string, paused: boolean) =>
			update.mutate({ id: threadId, jobId, paused }),
		run: (jobId: string) => run.mutate({ id: threadId, jobId }),
		remove: (jobId: string) => remove.mutateAsync({ id: threadId, jobId }),
		/** Everything a Stop paused on the thread comes back together. */
		resumeStopped: () => resumeStopped.mutate({ id: threadId }),
	};
}

/** The commands a thread's agent left running past its turn, and a person's Stop. */
export function useThreadCommands(threadId: string) {
	const queryClient = useQueryClient();
	const down = useLiveRefreshInterval() !== false;
	const list = useQuery({
		...orpc.threads.commands.queryOptions({ input: { id: threadId } }),
		refetchInterval: down ? 10_000 : false,
	});
	const stop = useMutation(
		orpc.threads.stopCommand.mutationOptions({
			meta: { ownError: "The confirm that asked for it" },
			onSettled: () =>
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
		}),
	);
	return {
		list,
		stop: (commandId: string) => stop.mutateAsync({ id: threadId, commandId }),
	};
}

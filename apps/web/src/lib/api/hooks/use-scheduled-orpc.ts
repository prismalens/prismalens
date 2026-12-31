// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { resolved } from "@/lib/feedback";
import { stoppedLine } from "../../stopped-items";
import { useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";
import { scheduleKey } from "./use-schedules-orpc";

/** What will start a turn on the thread by itself, and Resume for what a Stop paused; null reads nothing. */
export function useScheduledItems(threadId: string | null) {
	const queryClient = useQueryClient();
	const id = threadId ?? "";
	const { data } = useQuery({
		...orpc.threads.scheduled.queryOptions({ input: { id } }),
		enabled: !!threadId,
	});
	const resume = useMutation({
		meta: { ownError: "The notice over the message box that holds Resume" },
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

/**
 * The schedules that message one thread: add, change, run, delete. `refused` is the hook's, not one
 * call's: it still runs once the row or page is gone.
 */
export function useThreadSchedules(
	refused: Partial<Record<"run" | "update", (e: Error) => void>> = {},
) {
	const meta = { ownError: "Its dialog or its own toast names what failed" };
	const queryClient = useQueryClient();
	const onSettled = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
			queryClient.invalidateQueries({ queryKey: orpc.schedules.key() }),
		]);
	return {
		create: useMutation({
			...orpc.threads.createCron.mutationOptions({ meta }),
			onSettled,
		}),
		update: useMutation({
			...orpc.threads.updateCron.mutationOptions({ meta }),
			onError: refused.update,
			onSuccess: (_, { jobId }) => resolved(scheduleKey(jobId, "enabled")),
			onSettled,
		}),
		runNow: useMutation({
			...orpc.threads.runCron.mutationOptions({ meta }),
			onError: refused.run,
			onSuccess: (_, { jobId }) => resolved(scheduleKey(jobId, "run")),
			onSettled,
		}),
		remove: useMutation({
			...orpc.threads.deleteCron.mutationOptions({ meta }),
			onSettled,
		}),
	};
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { notice, resolved } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";
import { stoppedLine } from "../../stopped-items";
import { useLiveRefreshInterval } from "../live-refresh";
import { scheduleKey } from "./use-schedules-orpc";

/**
 * Continue for what a Stop held on the thread: its waiting messages, jobs, wakes and pull request
 * updates. `since` names the hold that was on screen, so a late press never releases a newer one.
 */
export function useResumeLine(threadId: string, ownError?: string) {
	const { orpc } = useHost();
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
					queryKey: orpc.threadRuns.line.key(),
				}),
			]),
	});
}

/** What will start a turn on the thread by itself, and Resume for what a Stop paused; null reads nothing. */
export function useScheduledItems(threadId: string | null) {
	const { orpc } = useHost();
	const id = threadId ?? "";
	const { data } = useQuery({
		...orpc.threads.scheduled.queryOptions({ input: { id } }),
		enabled: !!threadId,
	});
	const resume = useResumeLine(id, "The paused schedules dock shows it");
	const items = data?.items ?? [];
	return { items, stopped: stoppedLine(items), resume };
}

/** The timed jobs a thread's agent or person set on it, and what a person does with one. */
export function useThreadJobs(threadId: string) {
	const { orpc } = useHost();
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
	const { orpc } = useHost();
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

/** The schedules that message one thread: add, change, run, delete. */
export function useThreadSchedules(failed?: {
	update?: (e: Error) => void;
	run?: (e: Error) => void;
	move?: (e: Error) => void;
}) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const onSettled = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
			queryClient.invalidateQueries({ queryKey: orpc.schedules.key() }),
		]);
	const dialog = { ownError: "The schedule's dialog shows it" };
	const toast = { ownError: "Its own toast names what failed" };
	return {
		create: useMutation(
			orpc.threads.createCron.mutationOptions({ meta: dialog, onSettled }),
		),
		update: useMutation({
			...orpc.threads.updateCron.mutationOptions({
				meta: failed?.update ? toast : dialog,
			}),
			onSuccess: (_, { jobId }) => resolved(scheduleKey(jobId, "enabled")),
			onError: failed?.update,
			onSettled,
		}),
		runNow: useMutation({
			...orpc.threads.runCron.mutationOptions({ meta: toast }),
			onSuccess: (_, { jobId }) => {
				resolved(scheduleKey(jobId, "run"));
				notice({ title: "Run started" });
			},
			onError: failed?.run,
			onSettled,
		}),
		remove: useMutation(
			orpc.threads.deleteCron.mutationOptions({
				meta: { ownError: "The Delete dialog shows it" },
				onSettled,
			}),
		),
		// The same by the schedule's own id, for one whose thread is gone.
		updateOwn: useMutation(
			orpc.schedules.updateThreadSchedule.mutationOptions({
				meta: dialog,
				onSettled,
			}),
		),
		removeOwn: useMutation(
			orpc.schedules.removeThreadSchedule.mutationOptions({
				meta: { ownError: "The Delete dialog shows it" },
				onSettled,
			}),
		),
		move: useMutation({
			...orpc.schedules.moveThreadSchedule.mutationOptions({
				meta: failed?.move ? toast : dialog,
			}),
			onError: failed?.move,
			onSettled,
		}),
	};
}

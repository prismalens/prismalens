// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { resolved } from "@/lib/feedback";
import { stoppedLine } from "../../stopped-items";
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

/** The schedules that message one thread: add, change, run, delete. */
export function useThreadSchedules() {
	const queryClient = useQueryClient();
	const onSettled = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
			queryClient.invalidateQueries({ queryKey: orpc.schedules.key() }),
		]);
	return {
		create: useMutation({
			...orpc.threads.createCron.mutationOptions(),
			onSettled,
		}),
		update: useMutation({
			...orpc.threads.updateCron.mutationOptions(),
			onSuccess: (_, { jobId }) => resolved(scheduleKey(jobId, "enabled")),
			onSettled,
		}),
		runNow: useMutation({
			...orpc.threads.runCron.mutationOptions(),
			onSuccess: (_, { jobId }) => resolved(scheduleKey(jobId, "run")),
			onSettled,
		}),
		remove: useMutation({
			...orpc.threads.deleteCron.mutationOptions(),
			onSettled,
		}),
	};
}

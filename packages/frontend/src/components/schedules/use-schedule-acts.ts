// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useThreadSchedules } from "@/lib/api/hooks/use-scheduled-orpc";
import {
	scheduleKey,
	useDeleteSchedule,
	useRunScheduleNow,
	useSetScheduleEnabled,
} from "@/lib/api/hooks/use-schedules-orpc";
import { notice } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import type { Scheduled } from "./scheduled";

/** Run now, the switch and Delete, the same for a schedule of either kind. */
export function useScheduleActs(s: Scheduled) {
	const toggle = useSetScheduleEnabled();
	const start = useRunScheduleNow();
	const drop = useDeleteSchedule();
	const jobs = useThreadSchedules();
	const failed = (act: "enabled" | "run", title: string) => (error: unknown) =>
		notice({
			key: scheduleKey(idOf(s), act),
			title: `${title}: ${s.name}`,
			description: getErrorMessage(error),
			variant: "destructive",
		});
	const done = {
		onSuccess: () => notice({ title: "Run started" }),
		onError: failed("run", "Run not started"),
	};
	const switched = { onError: failed("enabled", "Schedule not updated") };
	return {
		busy:
			toggle.isPending ||
			start.isPending ||
			jobs.update.isPending ||
			jobs.runNow.isPending,
		runNow: () =>
			s.of.kind === "new"
				? start.mutate({ id: s.of.schedule.id }, done)
				: jobs.runNow.mutate(
						{ id: s.of.schedule.threadId, jobId: s.of.schedule.job.id },
						done,
					),
		setEnabled: (enabled: boolean) =>
			s.of.kind === "new"
				? toggle.mutate({ id: s.of.schedule.id, enabled }, switched)
				: jobs.update.mutate(
						{
							id: s.of.schedule.threadId,
							jobId: s.of.schedule.job.id,
							paused: !enabled,
						},
						switched,
					),
		remove: (): Promise<unknown> =>
			s.of.kind === "new"
				? drop.mutateAsync({ id: s.of.schedule.id })
				: jobs.remove.mutateAsync({
						id: s.of.schedule.threadId,
						jobId: s.of.schedule.job.id,
					}),
	};
}

const idOf = (s: Scheduled) =>
	s.of.kind === "new" ? s.of.schedule.id : s.of.schedule.job.id;

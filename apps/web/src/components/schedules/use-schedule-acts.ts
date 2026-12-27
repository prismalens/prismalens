// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useThreadSchedules } from "@/lib/api/hooks/use-scheduled-orpc";
import {
	scheduleKey,
	useDeleteSchedule,
	useRestoreSchedule,
	useRunScheduleNow,
	useSetScheduleEnabled,
} from "@/lib/api/hooks/use-schedules-orpc";
import { confirmed, notice } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import type { Scheduled } from "./scheduled";

/** Run now, the switch and Delete. Only a new-thread schedule can be put back, so only that one goes at once. */
export function useScheduleActs(s: Scheduled) {
	const failed =
		(act: "enabled" | "run" | "move", title: string) => (error: unknown) =>
			notice({
				key: scheduleKey(s.id, act),
				title: `${title}: ${s.name}`,
				description: getErrorMessage(error),
				variant: "destructive",
			});
	// The hooks' own callbacks: a refusal is still said once the row or page is gone.
	const switched = failed("enabled", "Schedule not updated");
	const refused = failed("run", "Run not started");
	const toggle = useSetScheduleEnabled(switched);
	const start = useRunScheduleNow(refused);
	const drop = useDeleteSchedule();
	const restore = useRestoreSchedule();
	const jobs = useThreadSchedules({
		update: switched,
		run: refused,
		move: failed("move", "Thread not picked"),
	});
	return {
		busy:
			toggle.isPending ||
			start.isPending ||
			jobs.update.isPending ||
			jobs.runNow.isPending ||
			jobs.move.isPending,
		/** For a thread's schedule whose thread is gone. */
		move: (threadId: string) =>
			s.of.kind === "thread" &&
			jobs.move.mutate({ jobId: s.of.schedule.job.id, threadId }),
		// A thread's schedule with no thread is stuck: nothing offers to run or switch it.
		runNow: () =>
			s.of.kind === "new"
				? start.mutate(
						{ id: s.of.schedule.id },
						{ onSuccess: () => notice({ title: "Run started" }) },
					)
				: s.of.schedule.threadId &&
					jobs.runNow.mutate({
						id: s.of.schedule.threadId,
						jobId: s.of.schedule.job.id,
					}),
		setEnabled: (enabled: boolean) =>
			s.of.kind === "new"
				? toggle.mutate({ id: s.of.schedule.id, enabled })
				: s.of.schedule.threadId &&
					jobs.update.mutate({
						id: s.of.schedule.threadId,
						jobId: s.of.schedule.job.id,
						paused: !enabled,
					}),
		asksFirst: s.of.kind === "thread",
		remove: async (): Promise<void> => {
			if (s.of.kind === "new") {
				const { undo } = await drop.mutateAsync({ id: s.of.schedule.id });
				confirmed({
					what: `Removed ${s.name}`,
					action: {
						label: "Undo",
						onClick: () => restore.mutate({ undo }),
					},
				});
			} else if (s.of.schedule.threadId)
				await jobs.remove.mutateAsync({
					id: s.of.schedule.threadId,
					jobId: s.of.schedule.job.id,
				});
			else await jobs.removeOwn.mutateAsync({ jobId: s.of.schedule.job.id });
		},
	};
}

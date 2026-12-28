// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RecurrenceInput, ScheduleMessagePage } from "@prismalens/wire";
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { resolved } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";

/** A schedule action's failure, shared by the list and the page: a retry from either clears it. */
export const scheduleKey = (id: string, act: "enabled" | "run") =>
	`schedule:${id}:${act}`;

/** Every device reads the same schedules; the `schedules` live topic refreshes them (#979). */
export function useSchedules() {
	const { orpc } = useHost();
	return useQuery(orpc.schedules.list.queryOptions({ input: {} }));
}

/** Rows a schedule's history shows at first, and adds each time. */
const SENT_PAGE = 10;

/** The messages a schedule sent that still exist, newest first; `threadId` for one that messages that thread. */
export function useSentMessages(id: string, threadId: string | null) {
	const { orpc } = useHost();
	const page = {
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (last: ScheduleMessagePage) =>
			last.nextCursor ?? undefined,
	};
	const own = useInfiniteQuery({
		...orpc.schedules.messages.infiniteOptions({
			input: (cursor: string | undefined) => ({ id, cursor, limit: SENT_PAGE }),
			...page,
		}),
		enabled: threadId === null,
	});
	const inThread = useInfiniteQuery({
		...orpc.threads.cronMessages.infiniteOptions({
			input: (cursor: string | undefined) => ({
				id: threadId ?? "",
				jobId: id,
				cursor,
				limit: SENT_PAGE,
			}),
			...page,
		}),
		enabled: threadId !== null,
	});
	return threadId === null ? own : inThread;
}

export function useSchedulePreview(recurrence: RecurrenceInput | null) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.schedules.preview.queryOptions({
			input: { recurrence: recurrence as RecurrenceInput },
		}),
		enabled: recurrence !== null,
		staleTime: 60_000,
		placeholderData: (prev) => prev,
	});
}

function useInvalidate() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return () =>
		queryClient.invalidateQueries({ queryKey: orpc.schedules.key() });
}

export function useCreateSchedule() {
	const { orpc } = useHost();
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.create.mutationOptions({
			meta: { ownError: "The schedule's dialog shows it" },
		}),
		onSuccess,
	});
}

export function useUpdateSchedule() {
	const { orpc } = useHost();
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.update.mutationOptions({
			meta: { ownError: "The schedule's dialog shows it" },
		}),
		onSuccess,
	});
}

/** `onError` is the hook's, not one call's: it still runs once the row or page is gone. */
export function useSetScheduleEnabled(onError: (e: Error) => void) {
	const { orpc } = useHost();
	const invalidate = useInvalidate();
	return useMutation({
		...orpc.schedules.setEnabled.mutationOptions({
			meta: { ownError: "Its own toast names what failed" },
		}),
		onSuccess: (_, { id }) => {
			resolved(scheduleKey(id, "enabled"));
			return invalidate();
		},
		onError,
	});
}

export function useRunScheduleNow(onError?: (e: Error) => void) {
	const { orpc } = useHost();
	const invalidate = useInvalidate();
	return useMutation({
		...orpc.schedules.runNow.mutationOptions({
			meta: onError && { ownError: "Its own toast names what failed" },
		}),
		onSuccess: (_, { id }) => {
			resolved(scheduleKey(id, "run"));
			return invalidate();
		},
		onError,
	});
}

export function useDeleteSchedule() {
	const { orpc } = useHost();
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.remove.mutationOptions(),
		onSuccess,
	});
}

export function useRestoreSchedule() {
	const { orpc } = useHost();
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.restore.mutationOptions(),
		onSuccess,
	});
}

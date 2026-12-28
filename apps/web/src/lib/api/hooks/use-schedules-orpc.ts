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
export const scheduleKey = (id: string, act: "enabled" | "run" | "move") =>
	`schedule:${id}:${act}`;

/** Every device reads the same schedules; the `schedules` live topic refreshes them (#979). */
export function useSchedules({ fresh = false }: { fresh?: boolean } = {}) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.schedules.list.queryOptions({ input: {} }),
		...(fresh ? { refetchOnMount: "always" as const } : {}),
	});
}

/** Rows a schedule's history shows at first. */
const SENT_PAGE = 10;
/** Rows read at a time of a day opened in place. */
const DAY_PAGE = 100;
/** The zone the server splits the history's days in: the one the rows are shown in. */
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The newest messages a schedule sent that still exist, and how many each day holds beyond them. */
export function useSentMessages(id: string, threadId: string | null) {
	const { orpc } = useHost();
	const own = useQuery({
		...orpc.schedules.messages.queryOptions({
			input: { id, limit: SENT_PAGE, tz: zone() },
		}),
		enabled: threadId === null,
	});
	const inThread = useQuery({
		...orpc.threads.cronMessages.queryOptions({
			input: { id: threadId ?? "", jobId: id, limit: SENT_PAGE, tz: zone() },
		}),
		enabled: threadId !== null,
	});
	return threadId === null ? own : inThread;
}

/** One day's messages, newest first; `from` skips the ones the first page already shows. */
export function useSentDay(
	id: string,
	threadId: string | null,
	day: string,
	from: string | null,
) {
	const { orpc } = useHost();
	const page = {
		initialPageParam: from ?? undefined,
		getNextPageParam: (last: ScheduleMessagePage) =>
			last.nextCursor ?? undefined,
	};
	const rest = (cursor: string | undefined) => ({
		cursor,
		day,
		limit: DAY_PAGE,
		tz: zone(),
	});
	const own = useInfiniteQuery({
		...orpc.schedules.messages.infiniteOptions({
			input: (cursor: string | undefined) => ({ id, ...rest(cursor) }),
			...page,
		}),
		enabled: threadId === null,
	});
	const inThread = useInfiniteQuery({
		...orpc.threads.cronMessages.infiniteOptions({
			input: (cursor: string | undefined) => ({
				id: threadId ?? "",
				jobId: id,
				...rest(cursor),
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

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RecurrenceInput } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { resolved } from "@/lib/feedback";
import type { OwnError } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

/** A schedule action's failure, shared by the list and the page: a retry from either clears it. */
export const scheduleKey = (id: string, act: "enabled" | "run" | "older") =>
	`schedule:${id}:${act}`;

/** Every device reads the same schedules; the `schedules` live topic refreshes them (#979). */
export function useSchedules() {
	return useQuery(orpc.schedules.list.queryOptions({ input: {} }));
}

export function useSchedule(id: string) {
	return useQuery(
		orpc.schedules.get.queryOptions({ input: { id, limit: 30 } }),
	);
}

export function useSchedulePreview(recurrence: RecurrenceInput | null) {
	return useQuery({
		...orpc.schedules.preview.queryOptions({
			input: { recurrence: recurrence as RecurrenceInput },
		}),
		enabled: recurrence !== null,
		staleTime: 60_000,
	});
}

function useInvalidate() {
	const queryClient = useQueryClient();
	return () =>
		queryClient.invalidateQueries({ queryKey: orpc.schedules.key() });
}

export function useCreateSchedule() {
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.create.mutationOptions({
			meta: { ownError: "The schedule's dialog shows it" },
		}),
		onSuccess,
	});
}

export function useUpdateSchedule() {
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.update.mutationOptions({
			meta: { ownError: "The schedule's dialog shows it" },
		}),
		onSuccess,
	});
}

export function useSetScheduleEnabled() {
	const invalidate = useInvalidate();
	return useMutation({
		...orpc.schedules.setEnabled.mutationOptions({
			meta: { ownError: "Its own toast names what failed" },
		}),
		onSuccess: (_, { id }) => {
			resolved(scheduleKey(id, "enabled"));
			return invalidate();
		},
	});
}

export function useRunScheduleNow(ownError?: OwnError) {
	const invalidate = useInvalidate();
	return useMutation({
		...orpc.schedules.runNow.mutationOptions({ meta: { ownError } }),
		onSuccess: (_, { id }) => {
			resolved(scheduleKey(id, "run"));
			return invalidate();
		},
	});
}

export function useDeleteSchedule() {
	const onSuccess = useInvalidate();
	return useMutation({
		...orpc.schedules.remove.mutationOptions({
			meta: { ownError: "The Delete dialog shows it" },
		}),
		onSuccess,
	});
}

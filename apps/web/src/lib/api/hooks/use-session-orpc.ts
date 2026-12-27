// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** One thread's compaction, from the meter, the divider or the box. */
export const compactKey = (id: string) => `compact:${id}`;

/** Compact a finished thread's session with its agent's own command (#1024). */
export function useCompactSession(id: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: ["threadRuns.compact", id],
		meta: { saves: compactKey(id) },
		mutationFn: (instructions?: string) =>
			orpc.threadRuns.compact.call({
				id,
				...(instructions?.trim() ? { instructions: instructions.trim() } : {}),
			}),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadRuns.key() }),
	});
}

/** Retry now, or Try again on a Blocked stop the user fixed (#1101). */
export function useRetryNow(id: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: ["threadRuns.retryNow", id],
		mutationFn: () => orpc.threadRuns.retryNow.call({ id }),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadRuns.key() }),
	});
}

/** Resume after a usage limit, or not; `message` is the draft sent when it resets; `null` removes a queued one. */
export function useSetAutoResume(id: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: ["threadRuns.setAutoResume", id],
		mutationFn: (input: { on: boolean; message?: string | null }) =>
			orpc.threadRuns.setAutoResume.call({ id, ...input }),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadRuns.key() }),
	});
}

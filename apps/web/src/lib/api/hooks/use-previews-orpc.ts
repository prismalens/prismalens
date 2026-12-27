// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import { useLiveRefreshInterval } from "../live-refresh";

/** The previews this build lists, as the server decides them; the change stream refreshes it, or a timer while that is down. */
export function usePreviews() {
	const { orpc } = useHost();
	const refetchInterval = useLiveRefreshInterval();
	return useQuery({
		...orpc.previews.list.queryOptions({ input: {} }),
		refetchInterval,
	});
}

/** Whether one is on, off until the server says otherwise. */
export const previewIsOn = (
	previews: readonly Preview[] | undefined,
	id: PreviewId,
): boolean => previews?.some((p) => p.id === id && p.on) ?? false;

/** Whether to draw a preview's part of a screen. */
export function usePreview(id: PreviewId): boolean {
	return previewIsOn(usePreviews().data, id);
}

/**
 * Turns one on or off. The list is read again either way: a refusal can still have moved the
 * switch, and an answer that comes late can be older than what another tab chose since.
 */
export function useSetPreview() {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: (v: { id: string; on: boolean }) => client.previews.set(v),
		onSuccess: (saved) =>
			queryClient.setQueryData(
				orpc.previews.list.queryKey({ input: {} }),
				saved,
			),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: orpc.previews.key() }),
	});
}

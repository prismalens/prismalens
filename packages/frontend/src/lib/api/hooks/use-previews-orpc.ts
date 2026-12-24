// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PreviewId } from "@prismalens/config/previews";
import type { Preview } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client, orpc } from "../orpc-client";

/** The previews this build lists, as the server decides them; the change stream refreshes it. */
export function usePreviews() {
	return useQuery(orpc.previews.list.queryOptions({ input: {} }));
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

/** Turns one on or off. A refusal can still have moved the switch, so the list is read again. */
export function useSetPreview() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (v: { id: string; on: boolean }) => client.previews.set(v),
		onSuccess: (saved) =>
			queryClient.setQueryData(
				orpc.previews.list.queryKey({ input: {} }),
				saved,
			),
		onError: () =>
			void queryClient.invalidateQueries({ queryKey: orpc.previews.key() }),
	});
}

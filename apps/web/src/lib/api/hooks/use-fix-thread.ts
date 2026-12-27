// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FixItem } from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** What a fix thread would send and where it would run (`POST …/fix-preview`); read when the dialog opens. */
export function useFixPreview(
	threadId: string | undefined,
	prId: string | undefined,
	items: FixItem[],
	enabled = true,
) {
	const { orpc } = useHost();
	const input = { id: threadId ?? "", prId: prId ?? "", items };
	return useQuery({
		...orpc.threads.fixPreview.queryOptions({ input }),
		// Outside the threads key, so a live hint never swaps what Start sends; a conflict refetches (#1176 D7).
		queryKey: ["fix-preview", input],
		enabled: enabled && !!threadId && !!prId && items.length > 0,
		staleTime: 0,
		retry: false,
	});
}

/** Start the previewed fix thread; a changed preview answers CONFLICT. */
export function useStartFixThread() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.fixStart.mutationOptions({
			meta: { ownError: "The Fix dialog shows it" },
		}),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
	});
}

/** Re-run one check on the host; a retry sends the same confirm key. */
export function useRerunCheck() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.prCheckRerun.mutationOptions({
			meta: { ownError: "The check's row says it failed" },
		}),
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: orpc.threads.pullRequests.key(),
			}),
	});
}

/** The files a PR changes, read live from the host. */
export function usePrFiles(
	threadId: string | undefined,
	prId: string | undefined,
	enabled = true,
) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threads.prFiles.queryOptions({
			input: { id: threadId ?? "", prId: prId ?? "" },
		}),
		enabled: enabled && !!threadId && !!prId,
		staleTime: 60_000,
		retry: false,
	});
}

/** What a fork or side question of this thread carries over. */
export function useForkPreview(threadId: string | undefined, enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threads.forkPreview.queryOptions({
			input: { id: threadId ?? "" },
		}),
		enabled: enabled && !!threadId,
		staleTime: 30_000,
	});
}

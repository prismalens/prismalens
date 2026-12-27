// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** How often an open panel asks for its PRs; the server reads the host at most once a minute. */
export const PANEL_PR_POLL_MS = 60_000;

/**
 * The panel's PRs (`GET /threads/{id}/pull-requests`). A pushed status writes the row,
 * and the live feed refetches it; subscriptions live in `use-pr-subscriptions` (#1179).
 */
export function usePanelPullRequests(
	threadId: string | null,
	enabled: boolean,
) {
	const { orpc } = useHost();
	const query = useQuery({
		...orpc.threads.pullRequests.queryOptions({
			input: { id: threadId ?? "" },
		}),
		enabled: enabled && !!threadId,
		refetchInterval: PANEL_PR_POLL_MS,
	});
	const settings = useQuery({
		...orpc.settings.threadContext.get.queryOptions({ input: {} }),
		enabled: enabled && !!threadId,
	});
	return { data: query.data, prLinks: settings.data?.prLinks };
}

/** Whether a pull request's checks and reviews wake the thread. The switch shows the press at once. */
export function useWatchPullRequest(threadId: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const change = useMutation({
		mutationKey: ["threads", "watchPullRequest"],
		mutationFn: ({ prId, on }: { prId: string; on: boolean }) =>
			(on
				? orpc.threads.watchPullRequest
				: orpc.threads.unwatchPullRequest
			).call({ id: threadId, prId }),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: orpc.threads.pullRequests.key(),
				}),
				queryClient.invalidateQueries({ queryKey: orpc.prSubscriptions.key() }),
			]),
	});
	return {
		set: (prId: string, on: boolean) => change.mutate({ prId, on }),
		/** What the person just asked for, until the read says it too. */
		wants: (prId: string) =>
			change.isPending && change.variables.prId === prId
				? change.variables.on
				: undefined,
	};
}

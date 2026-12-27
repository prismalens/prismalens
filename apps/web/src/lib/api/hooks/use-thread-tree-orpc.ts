// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useHost } from "@/lib/host/session";
import { useLiveRefreshInterval } from "../live-refresh";

/** Who started a thread and the threads it started (`GET /threads/{id}/links`). */
export function useThreadLinks(id: string | null, live = false) {
	const { orpc } = useHost();
	const down = useLiveRefreshInterval() !== false;
	return useQuery({
		...orpc.threadTree.links.queryOptions({ input: { id: id ?? "" } }),
		enabled: !!id,
		// The change stream re-reads it while up; it polls only while the stream is down (#1181).
		refetchInterval: live && down ? 10_000 : false,
	});
}

/** Ends "Allow for threads started from here" (host only). */
export function useRevokeTreeAllowance() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threadTree.revokeAllowance.mutationOptions(),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadTree.key() }),
	});
}

/** Applies or dismisses an agent's proposal; the server applies it through the normal API. */
export function useResolveProposal() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const apply = useMutation({
		...orpc.threadTree.applyProposal.mutationOptions({
			meta: { ownError: "The line on the proposal" },
		}),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadTree.key() }),
	});
	const dismiss = useMutation({
		...orpc.threadTree.dismissProposal.mutationOptions({
			meta: { ownError: "The line on the proposal" },
		}),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threadTree.key() }),
	});
	return { apply, dismiss };
}

/** Re-reads the links when a live `subagent` event changes what the window shows. */
export function useLinksFollowSubagents(id: string, signature: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	useEffect(() => {
		if (!signature) return;
		void queryClient.invalidateQueries({
			queryKey: orpc.threadTree.links.queryKey({ input: { id } }),
		});
	}, [queryClient, id, signature]);
}

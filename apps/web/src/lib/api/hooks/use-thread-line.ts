// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import { useLiveRefreshInterval } from "../live-refresh";

/** The messages waiting for a thread's agent, in the order they go, and what holds them; null reads nothing. */
export function useThreadLine(threadId: string | null) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threadRuns.line.queryOptions({ input: { id: threadId ?? "" } }),
		enabled: !!threadId,
		refetchInterval: useLiveRefreshInterval(),
	});
}

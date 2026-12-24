// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";

/** The messages waiting for a thread's agent, in the order they go, and what holds them; null reads nothing. */
export function useThreadLine(threadId: string | null) {
	return useQuery({
		...orpc.investigations.line.queryOptions({ input: { id: threadId ?? "" } }),
		enabled: !!threadId,
		refetchInterval: useLiveRefreshInterval(),
	});
}

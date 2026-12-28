// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import { useLiveRefreshInterval } from "../live-refresh";

/** The messages waiting for a thread's agent, in the order they go, and what holds them; null reads nothing. */
export function useThreadLine(threadId: string | null) {
	const { orpc } = useHost();
	const id = threadId ?? "";
	return useQuery({
		...orpc.threadRuns.line.queryOptions({ input: { id } }),
		// The server sends a page at a time; `after` is set while more wait.
		queryFn: async ({ signal }) => {
			const line = await orpc.threadRuns.line.call({ id }, { signal });
			const messages = [...line.messages];
			let { after } = line;
			while (after) {
				const next = await orpc.threadRuns.line.call({ id, after }, { signal });
				messages.push(...next.messages);
				after = next.after;
			}
			return { ...line, messages, after: undefined };
		},
		enabled: !!threadId,
		refetchInterval: useLiveRefreshInterval(),
	});
}

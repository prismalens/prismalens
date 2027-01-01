// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/lib/api/orpc-client";
import { useLiveRefreshInterval } from "../live-refresh";

/** The messages waiting for a thread's agent, in the order they go, and what holds them; null reads nothing. */
export function useThreadLine(threadId: string | null) {
	const id = threadId ?? "";
	return useQuery({
		...orpc.threadRuns.line.queryOptions({ input: { id } }),
		// The server sends a page at a time; `after` is set while more wait.
		queryFn: async ({ signal }) => {
			const line = await orpc.threadRuns.line.call({ id }, { signal });
			// By id: a page starts the line over when the message it goes on from has left.
			const messages = new Map(line.messages.map((m) => [m.messageId, m]));
			let { after } = line;
			while (after) {
				const next = await orpc.threadRuns.line.call({ id, after }, { signal });
				for (const m of next.messages) messages.set(m.messageId, m);
				after = next.after;
			}
			return { ...line, messages: [...messages.values()], after: undefined };
		},
		enabled: !!threadId,
		refetchInterval: useLiveRefreshInterval(),
	});
}

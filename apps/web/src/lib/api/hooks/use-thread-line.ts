// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

const OWN = {
	meta: { ownError: "The line under the waiting messages" },
	// Made offline, it fails now: one kept for later would act on whatever runs by then.
	networkMode: "always",
} as const;

/** What a person does with a thread's waiting messages; each ends once the list was read again. */
export function useQueuedChanges(id: string) {
	const client = useQueryClient();
	const { threadRuns } = orpc;
	const edit = useMutation(threadRuns.editMessage.mutationOptions({ ...OWN }));
	const openEdit = useMutation(threadRuns.openEdit.mutationOptions({ ...OWN }));
	const cancelEdit = useMutation(
		threadRuns.cancelEdit.mutationOptions({ ...OWN }),
	);
	const withdraw = useMutation(
		threadRuns.withdrawMessage.mutationOptions({ ...OWN }),
	);
	const restore = useMutation(
		threadRuns.restoreMessage.mutationOptions({ ...OWN }),
	);
	const sendNow = useMutation(
		threadRuns.sendMessageNow.mutationOptions({ ...OWN }),
	);
	const place = useMutation(
		threadRuns.placeMessage.mutationOptions({ ...OWN }),
	);
	// Read again after a refusal too: the row it was about has changed.
	const settled = <T>(change: Promise<T>) =>
		change.finally(() =>
			client.invalidateQueries({
				queryKey: threadRuns.line.queryKey({ input: { id } }),
			}),
		);
	return {
		/** Holds the message while it is edited; `replaces` is the edit open on it now. */
		openEdit: (messageId: string, replaces: string | null) =>
			settled(openEdit.mutateAsync({ id, messageId, replaces })),
		cancelEdit: (messageId: string, editId: string) =>
			settled(
				cancelEdit.mutateAsync({ id, messageId, editId }).catch((e) => {
					// Taken over elsewhere or no longer waiting: nothing of this edit is left to end.
					if (!(e instanceof ORPCError) || e.status !== 409) throw e;
				}),
			),
		edit: (messageId: string, editId: string, text: string) =>
			settled(edit.mutateAsync({ id, messageId, editId, text })),
		withdraw: (messageId: string) =>
			settled(withdraw.mutateAsync({ id, messageId })),
		/** Puts a message just withdrawn back in its place. */
		restore: (messageId: string) =>
			settled(restore.mutateAsync({ id, messageId })),
		sendNow: (messageId: string) =>
			settled(sendNow.mutateAsync({ id, messageId })),
		place: (messageId: string, before: string | null) =>
			settled(place.mutateAsync({ id, messageId, before })),
	};
}

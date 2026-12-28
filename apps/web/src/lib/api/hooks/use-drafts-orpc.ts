// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ComposerScope } from "@prismalens/contracts";
import { type QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { orpc } from "../orpc-client";

/** The scope's saved draft, read once per mount: the box owns it after that. */
export function useServerDraft(
	scope: ComposerScope | null,
	client?: QueryClient,
) {
	return useQuery(
		{
			...orpc.drafts.get.queryOptions({
				input: { scope: (scope ?? "new:home") as ComposerScope },
			}),
			enabled: !!scope,
			staleTime: Number.POSITIVE_INFINITY,
			// Nothing is kept once the box closes: a reopened one reads what the server holds now.
			gcTime: 0,
			refetchOnWindowFocus: false,
			retry: false,
		},
		client,
	);
}

/** What the server holds for the scope right now, past the mount-time read. */
export function fetchServerDraft(client: QueryClient, scope: ComposerScope) {
	return client.fetchQuery({
		...orpc.drafts.get.queryOptions({ input: { scope } }),
		staleTime: 0,
		// Kept, it would answer a box opened later with a draft that has moved on.
		gcTime: 0,
	});
}

export function useSaveDraft(client?: QueryClient) {
	return useMutation(
		orpc.drafts.put.mutationOptions({
			meta: { ownError: "The line under the box, once" },
		}),
		client,
	);
}

export function useDeleteDraft() {
	return useMutation(orpc.drafts.delete.mutationOptions());
}

/** The draft's uploaded files: name, type, size and whether each was a folded paste. */
export function useDraftAttachments(
	scope: ComposerScope | null,
	ids: string[],
) {
	return useQuery({
		...orpc.drafts.attachments.queryOptions({
			input: { scope: (scope ?? "new:home") as ComposerScope },
		}),
		enabled: !!scope && ids.length > 0,
		staleTime: Number.POSITIVE_INFINITY,
	});
}

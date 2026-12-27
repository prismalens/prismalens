// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

/** A stored git host token, as the connection the API keeps it in. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** What stops using a connection once it is deleted. */
export function useConnectionDeletionImpact(id: string | null) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.integrations.getConnectionDeletionImpact.queryOptions({
			input: { id: id ?? "" },
		}),
		enabled: !!id,
	});
}

export function useDeleteConnection() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.integrations.deleteConnection.mutationOptions({
			meta: { ownError: "The Delete dialog shows it" },
		}),
		onSuccess: (_, { id }) => {
			// The re-read asks each host's CLI and takes seconds; the token leaves the list now.
			queryClient.setQueryData(
				orpc.sources.gitHosts.queryKey({ input: {} }),
				(hosts) =>
					hosts?.map((h) => {
						const stored = h.stored.filter((t) => t.connectionId !== id);
						return {
							...h,
							stored,
							ambiguous: h.ambiguous && stored.length > 1,
						};
					}),
			);
			queryClient.invalidateQueries({ queryKey: orpc.sources.key() });
		},
	});
}

/** The test writes the connection's status and last error, which Git hosts shows. */
export function useTestConnection() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.integrations.testConnection.mutationOptions({
			meta: { ownError: "The line under the token" },
		}),
		onSettled: () => {
			queryClient.invalidateQueries({ queryKey: orpc.sources.key() });
		},
	});
}

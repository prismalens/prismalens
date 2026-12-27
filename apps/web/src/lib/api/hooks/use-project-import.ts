// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Importing projects from the coding agents' local history (#1239). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import { repositoryKeys } from "./use-repositories-orpc";

/** Whether this client may import (the host's own session), whether the card was put away, and the agents read. */
export function useImportAvailability(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.projectImport.importAvailable.queryOptions({ input: {} }),
		enabled,
		staleTime: 60_000,
	});
}

export function useDismissImport() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectImport.dismissImport.mutationOptions({
			meta: {
				ownError:
					"Quiet: this device leaves first run anyway, and the next start saves it",
			},
		}),
		onSuccess: (data) =>
			queryClient.setQueryData(
				orpc.projectImport.importAvailable.queryKey({ input: {} }),
				data,
			),
	});
}

/** One scan; nothing is read until it runs. */
export function useScanImport() {
	const { orpc } = useHost();
	return useMutation(
		orpc.projectImport.scanImport.mutationOptions({
			meta: { ownError: "The list says why" },
		}),
	);
}

export function useCommitImport() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectImport.commitImport.mutationOptions({
			meta: { ownError: "The line under the list" },
		}),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
		},
	});
}

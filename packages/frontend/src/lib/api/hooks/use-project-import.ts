// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Importing projects from the coding agents' local history (#1239). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../orpc-client";
import { repositoryKeys } from "./use-repositories-orpc";
import { serviceKeys } from "./use-services-orpc";

/** Whether this client may import (the host's own session), whether the card was put away, and the agents read. */
export function useImportAvailability(enabled = true) {
	return useQuery({
		...orpc.projectImport.importAvailable.queryOptions({ input: {} }),
		enabled,
		staleTime: 60_000,
	});
}

export function useDismissImport() {
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectImport.dismissImport.mutationOptions(),
		onSuccess: (data) =>
			queryClient.setQueryData(
				orpc.projectImport.importAvailable.queryKey({ input: {} }),
				data,
			),
	});
}

/** One scan; nothing is read until it runs. */
export function useScanImport() {
	return useMutation(orpc.projectImport.scanImport.mutationOptions());
}

export function useCommitImport() {
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectImport.commitImport.mutationOptions(),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
			queryClient.invalidateQueries({ queryKey: serviceKeys.lists() });
		},
	});
}

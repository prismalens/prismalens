// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client, orpc } from "../orpc-client";

/** What Always allow holds, newest first; the change stream refreshes it. */
export const useAllowances = () =>
	useQuery(orpc.allowances.list.queryOptions({ input: {} }));

export function useRemoveAllowance() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.allowances.remove({ id }),
		onSuccess: (left) =>
			queryClient.setQueryData(
				orpc.allowances.list.queryKey({ input: {} }),
				left,
			),
	});
}

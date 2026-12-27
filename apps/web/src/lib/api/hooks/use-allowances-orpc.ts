// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** What Always allow holds, newest first; the change stream refreshes it. */
export const useAllowances = () => {
	const { orpc } = useHost();
	return useQuery(orpc.allowances.list.queryOptions({ input: {} }));
};

/** Makes one count in every project, or only in its own place again. */
export function useSetAllowanceEverywhere() {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: ["allowances", "setEverywhere"],
		mutationFn: (set: { id: string; everywhere: boolean }) =>
			client.allowances.setEverywhere(set),
		onSuccess: (list) =>
			queryClient.setQueryData(
				orpc.allowances.list.queryKey({ input: {} }),
				list,
			),
	});
}

export function useRemoveAllowance() {
	const { client, orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		mutationKey: ["allowances", "remove"],
		mutationFn: (id: string) => client.allowances.remove({ id }),
		onSuccess: (left) =>
			queryClient.setQueryData(
				orpc.allowances.list.queryKey({ input: {} }),
				left,
			),
	});
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

/** Git hosts → "Images from the git host"; absent is on. */
export function useHostImages(): boolean {
	const { orpc } = useHost();
	const images = useQuery({
		...orpc.sources.hostImages.queryOptions({ input: {} }),
		staleTime: 30_000,
	});
	return images.data?.enabled !== false;
}

/** A draft's probe: the address and credential only; nothing is saved. */
export function useTestSource() {
	const { orpc } = useHost();
	return useMutation(
		orpc.sources.test.mutationOptions({
			meta: { ownError: "The Connect dialog shows it" },
		}),
	);
}

export function useConnectSource() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.sources.connect.mutationOptions({
			meta: { ownError: "The Connect dialog shows it" },
		}),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: orpc.sources.key() });
			queryClient.invalidateQueries({ queryKey: orpc.integrations.key() });
		},
	});
}

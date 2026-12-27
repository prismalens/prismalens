// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { QueryClient } from "@tanstack/react-query";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { hasConnected } from "@/lib/api/live-refresh";
import { saveErrors } from "@/lib/save-errors";
import { ConnectionError } from "./host-api";
import { HOME, hostOf } from "./session";

/** The one way the app makes a query client: one per host, never shared by two. */
export function createHostQueryClient(): QueryClient {
	const queryClient: QueryClient = new QueryClient({
		mutationCache: saveErrors(),
		defaultOptions: {
			queries: {
				staleTime: 60 * 1000,
				refetchOnWindowFocus: false,
				retry: (failureCount, error) => {
					// The error page shows a connection error at once.
					if (error instanceof ConnectionError) return false;
					// A 4xx will not change on a retry, and a 429 asks us to slow down
					// (#527): only server and network failures are worth another try.
					if (
						error instanceof ORPCError &&
						error.status >= 400 &&
						error.status < 500
					)
						return false;
					return failureCount < 3;
				},
				retryDelay: (attemptIndex) => Math.min(100 * 2 ** attemptIndex, 1000),
				// A first load that cannot reach the server shows the error page. Once the app has
				// reached it, by its stream or its device check, a failing first load stays in its
				// page under the reconnect line (#1101 category 12).
				// A paired host never does: the rest of the app works without it.
				throwOnError: (error, query) =>
					hostOf(queryClient).id === HOME &&
					error instanceof ConnectionError &&
					query.state.data === undefined &&
					!hasConnected(queryClient) &&
					queryClient.getQueryData(
						operatorQueryOptions(queryClient).queryKey,
					) === undefined,
			},
		},
	});
	return queryClient;
}

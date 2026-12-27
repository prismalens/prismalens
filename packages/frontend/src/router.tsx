// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setActionRefresh } from "@/components/kit/admission";
import { RouteFault } from "@/components/shell/Fault";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { hasConnected } from "@/lib/api/live-refresh";
import { ConnectionError } from "@/lib/api/orpc-client";
import { holdForFirstPaint, landingPage } from "@/lib/first-paint";
import { saveErrors } from "@/lib/save-errors";
import { routeTree } from "./routeTree.gen";

/**
 * Shared QueryClient instance
 *
 * Created here so it can be passed to both:
 * 1. Router context (for use in beforeLoad hooks)
 * 2. QueryClientProvider (for use in React components)
 */
export const queryClient: QueryClient = new QueryClient({
	mutationCache: saveErrors(),
	defaultOptions: {
		queries: {
			staleTime: 60 * 1000, // 1 minute
			refetchOnWindowFocus: false,
			retry: (failureCount, error) => {
				// Don't retry connection errors - they should show error page immediately
				if (error instanceof ConnectionError) {
					return false;
				}
				// A 4xx will not change on a retry, and a 429 asks us to slow down
				// (#527): only server and network failures are worth another try.
				if (
					error instanceof ORPCError &&
					error.status >= 400 &&
					error.status < 500
				) {
					return false;
				}
				return failureCount < 3;
			},
			retryDelay: (attemptIndex) => Math.min(100 * 2 ** attemptIndex, 1000),
			// A first load that cannot reach the server shows the error page. Once the app has
			// reached it, a query loading for the first time fails under the reconnect line
			// instead, so a dropped link never replaces the page (#1101 category 12).
			// The device check answering proves the server is up: one failing call stays in its page.
			throwOnError: (error, query) =>
				error instanceof ConnectionError &&
				query.state.data === undefined &&
				!hasConnected() &&
				queryClient.getQueryData(operatorQueryOptions().queryKey) === undefined,
		},
	},
});
// An action's `refreshes` re-reads every shown query before its run counts as settled
// (kit/admission.ts); an unshown one is marked stale and re-reads when it mounts.
setActionRefresh((keys) =>
	Promise.all(
		keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
	),
);

/**
 * Router context type
 * Provides access to queryClient in route beforeLoad hooks
 */
export interface RouterContext {
	queryClient: QueryClient;
}

export function getRouter() {
	// The device check every signed-in page waits on starts now, beside hydration, not after it
	// (#1101 category 12); the layout's beforeLoad reuses the request in flight.
	if (typeof window !== "undefined")
		void queryClient.prefetchQuery(operatorQueryOptions());
	const router = createRouter({
		routeTree,
		scrollRestoration: true,
		context: { queryClient },
		// A page's crash keeps the shell; only the root's own falls back to RootError.
		defaultErrorComponent: RouteFault,
	});
	// The landing page's code starts with the device check, not after it, and its first
	// paint gets the link before the calls it does not need (#1101 category 12).
	if (typeof window !== "undefined") {
		const path = window.location.pathname;
		const at = path + window.location.search;
		holdForFirstPaint(at);
		const routes = [...router.getMatchedRoutes(path)[0]];
		const target = landingPage(at)?.routeId;
		const redirected =
			target && router.routesById[target as keyof typeof router.routesById];
		if (redirected) routes.push(redirected);
		for (const route of routes)
			void router.loadRouteChunk(route)?.catch(() => {});
	}

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}

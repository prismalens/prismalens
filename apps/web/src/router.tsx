// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setActionRefresh } from "@/components/kit/admission";
import { RouteFault } from "@/components/shell/Fault";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { holdForFirstPaint, landingPage } from "@/lib/first-paint";
import { createHostQueryClient } from "@/lib/host/query-client";
import { routeTree } from "./routeTree.gen";

/** Home's query client: the router's loaders and the root provider read the same one. */
export const queryClient = createHostQueryClient();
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
	// The device check every signed-in page waits on starts now, beside the first render, not after it
	// (#1101 category 12); the layout's beforeLoad reuses the request in flight.
	void queryClient.prefetchQuery(operatorQueryOptions(queryClient));
	const router = createRouter({
		routeTree,
		scrollRestoration: true,
		context: { queryClient },
		// A page's crash keeps the shell; only the root's own falls back to RootError.
		defaultErrorComponent: RouteFault,
	});
	// The landing page's code starts with the device check, not after it, and its first
	// paint gets the link before the calls it does not need (#1101 category 12).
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

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}

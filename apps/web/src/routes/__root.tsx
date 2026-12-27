// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/// <reference types="vite/client" />

import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import {
	createRootRouteWithContext,
	type ErrorComponentProps,
	Link,
	Outlet,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { useEffect } from "react";
import { UnreadProvider } from "@/components/attention/UnreadProvider";
import { useLastWorkingPage } from "@/components/settings/use-leave";
import { AppFrame, useBootFrameGone } from "@/components/shell/AppFrame";
import { FaultNotice } from "@/components/shell/Fault";
import { SearchAddress } from "@/components/shell/SearchAddress";
import { TitleBarStrip } from "@/components/TitleBarStrip";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/toaster";
import { ConnectionError } from "@/lib/api/orpc-client";
import { desktopBridge } from "@/lib/desktop";
import { hostOf } from "@/lib/host/session";
import { useLateFonts } from "@/lib/late-fonts";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import { useTitleRowEdges } from "@/lib/title-row";
import { queryClient, type RouterContext } from "@/router";

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootLayout,
	errorComponent: RootError,
	notFoundComponent: NotFound,
});

function RootLayout() {
	const router = useRouter();
	useEffect(
		() =>
			desktopBridge()?.onRoute?.((href) => {
				// Desktop can dismiss first run on the server while Welcome is open (#1520).
				if (router.state.location.pathname === "/welcome") {
					queryClient.removeQueries({
						queryKey: hostOf(
							queryClient,
						).orpc.projectImport.importAvailable.queryKey({
							input: {},
						}),
						exact: true,
					});
				}
				void router.navigate({ href });
			}),
		[router],
	);
	useBootFrameGone();
	// Not in the page layout: the sidebar can be used before that has loaded.
	useLastWorkingPage();
	useTitleRowEdges();
	useLateFonts();
	return (
		<ThemeProvider>
			<QueryClientProvider client={queryClient}>
				<Toaster>
					<UnreadProvider>
						<AppFrame>
							<Outlet />
						</AppFrame>
					</UnreadProvider>
				</Toaster>
				{/* Opt-in: its floating toggle covered content in every shot and judged build (#1101). */}
				{import.meta.env.VITE_QUERY_DEVTOOLS === "1" && (
					<ReactQueryDevtools initialIsOpen={false} />
				)}
			</QueryClientProvider>
		</ThemeProvider>
	);
}

function NotFound() {
	const path = useRouterState({ select: (s) => s.location.pathname });
	if (path === "/search") return <SearchAddress />;
	return (
		<div className="flex flex-col items-center justify-center gap-4 py-16">
			<h1 className="text-display">Nothing here</h1>
			<p className="max-w-md text-center text-body text-text-2">
				This address does not match a page. It may have moved.
			</p>
			<Button asChild>
				<Link to="/">Open Home</Link>
			</Button>
		</div>
	);
}

function RootError({ error }: ErrorComponentProps) {
	useBootFrameGone();
	const isConnectionError = error instanceof ConnectionError;

	if (isConnectionError) {
		return (
			<div className="min-h-screen bg-canvas">
				<TitleBarStrip />
				<div className="flex min-h-screen flex-col items-center justify-center gap-4">
					<ServerOff className="size-6 text-danger" />
					<h1 className="text-title">PrismaLens is not answering</h1>
					<p className="max-w-md text-center text-body text-text-2">
						The page could not reach the PrismaLens server. Check that it is
						running, then try again.
					</p>
					<Button onClick={() => window.location.reload()}>Try again</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-screen bg-canvas">
			<TitleBarStrip />
			<div className="flex min-h-screen items-center justify-center">
				<FaultNotice
					place="app"
					error={error}
					onRetry={() => window.location.reload()}
				/>
			</div>
		</div>
	);
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/// <reference types="vite/client" />

import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import {
	createRootRouteWithContext,
	type ErrorComponentProps,
	HeadContent,
	Link,
	Outlet,
	Scripts,
	useHydrated,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useLayoutEffect,
} from "react";
import { UnreadProvider } from "@/components/attention/UnreadProvider";
import { Sidebar } from "@/components/Sidebar";
import { useLastWorkingPage } from "@/components/settings/use-leave";
import { AgentBatchToasts } from "@/components/shell/batch-toast";
import { FaultNotice } from "@/components/shell/Fault";
import { ReconnectLine } from "@/components/shell/ReconnectLine";
import { SearchAddress } from "@/components/shell/SearchAddress";
import { TitleBarStrip } from "@/components/TitleBarStrip";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/toaster";
import { ConnectionError, orpc } from "@/lib/api/orpc-client";
import { FONT_COOKIE, SYSTEM_FONT_STACK } from "@/lib/appearance";
import { desktopBridge } from "@/lib/desktop";
import { EARLY_KEYS_SCRIPT } from "@/lib/early-keys";
import { EARLY_FETCH_SCRIPT } from "@/lib/first-paint";
import { useLateFonts } from "@/lib/late-fonts";
import { MANAGING, managing } from "@/lib/managing";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import { DEFAULT_THEME, SYSTEM_DARK, THEME_COOKIE } from "@/lib/theme";
import { useTitleRowEdges } from "@/lib/title-row";
import { queryClient, type RouterContext } from "@/router";
import appCss from "../app.css?url";

/**
 * Pre-paint theme stamp.
 *
 * The app ships as a static SPA (`pl up`, issue #237): the HTML that reaches
 * the browser is a prerendered shell that knows nothing about this visitor's
 * cookies, and React only runs once it has parsed. This inline script runs
 * FIRST and writes `<html class>` from the cookie — the whole job the deleted
 * `getThemeServerFn` was doing. Without it, every load flashes the default
 * theme before React corrects it.
 */
const PRE_PAINT = `(function(){try{
var g=function(n){var m=document.cookie.match(new RegExp('(^|; )'+n+'=([^;]*)'));return m?decodeURIComponent(m[2]):null;};
var e=document.documentElement;
var c=g(${JSON.stringify(THEME_COOKIE)});var t=c==='light'?'light':c==='system'?(window.matchMedia(${JSON.stringify(SYSTEM_DARK)}).matches?'dark':'light'):${JSON.stringify(DEFAULT_THEME)};
e.classList.remove('light','dark');e.classList.add(t);
if(${MANAGING}.test(location.pathname))e.setAttribute('data-managing','');
try{var q=new URLSearchParams(location.search);['calm','box'].forEach(function(k){var s='prismalens-'+(k==='box'?'calm-box':k);if(q.has(k))localStorage.setItem(s,q.get(k));var v=localStorage.getItem(s);if({calm:/^(little|clearly)$/,box:/^(line|raised)$/}[k].test(v||''))e.setAttribute('data-'+k,v);});}catch(_){}
var d=window.prismalensDesktop;if(d)e.setAttribute('data-desktop',d.platform);
try{var l=JSON.parse(localStorage.getItem('pl.layout')||'{}');var b=l.sidebar||(l.sidebarFolded?'folded':'full');if(b==='folded')e.setAttribute('data-sidebar-folded','');if(b==='hidden')e.setAttribute('data-sidebar-hidden','');}catch(_){}
if(g(${JSON.stringify(FONT_COOKIE)})==='system'){e.style.setProperty('--font-sans',${JSON.stringify(SYSTEM_FONT_STACK)});e.setAttribute('data-font','system');}
}catch(_){}})();`;

export const Route = createRootRouteWithContext<RouterContext>()({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			// The keyboard shrinks the layout where honoured; iOS uses `--kb-inset` (use-keyboard-inset).
			{
				name: "viewport",
				content:
					"width=device-width, initial-scale=1, interactive-widget=resizes-content",
			},
			{ name: "theme-color", content: "#0d0d10" },
			{ title: "PrismaLens" },
			{
				name: "description",
				content: "Runs your coding agents on your computer",
			},
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
			{ rel: "manifest", href: "/manifest.webmanifest" },
		],
		// The head function's `scripts` key is what router-core maps onto the
		// match's `headScripts`, i.e. this renders INSIDE <head>. A raw <script>
		// written into the JSX <head> is not an option: TanStack Start renders
		// the head through `HeadContent` and silently drops anything else there,
		// which is exactly how the first attempt vanished from the shell.
		scripts: [
			{ children: PRE_PAINT },
			{ children: EARLY_KEYS_SCRIPT },
			{ children: EARLY_FETCH_SCRIPT },
		],
	}),
	component: RootLayout,
	errorComponent: RootError,
	notFoundComponent: NotFound,
});

/**
 * The prerendered shell draws no route, so the route mounts once the shell has hydrated;
 * hydrating it straight away failed on every page (React error #418).
 */
function RouteOutlet() {
	return useHydrated() ? <Outlet /> : null;
}

/** Everything measures the left bar by `--sidebar-w`; a managing page has none. */
function AppFrame({ children }: { children: ReactNode }) {
	const hydrated = useHydrated();
	const away =
		useRouterState({ select: (s) => managing(s.location.pathname) }) &&
		hydrated;
	// Before hydration the prepaint mark hides the prerendered bar; the route decides from here on.
	useLayoutEffect(() => {
		if (hydrated) document.documentElement.removeAttribute("data-managing");
	}, [hydrated]);
	return (
		<div
			className="min-h-dvh bg-canvas text-text-1"
			style={away ? ({ "--sidebar-w": "0px" } as CSSProperties) : undefined}
		>
			{children}
		</div>
	);
}

function RootLayout() {
	const router = useRouter();
	useEffect(
		() =>
			desktopBridge()?.onRoute?.((href) => {
				// Desktop can dismiss first run on the server while Welcome is open (#1520).
				if (router.state.location.pathname === "/welcome") {
					queryClient.removeQueries({
						queryKey: orpc.projectImport.importAvailable.queryKey({
							input: {},
						}),
						exact: true,
					});
				}
				void router.navigate({ href });
			}),
		[router],
	);
	// Not in the page layout: the sidebar can be used before that has loaded.
	useLastWorkingPage();
	useTitleRowEdges();
	useLateFonts();
	return (
		<html lang="en" className={DEFAULT_THEME} suppressHydrationWarning>
			<head>
				<HeadContent />
			</head>
			<body className="font-sans">
				<ThemeProvider>
					<QueryClientProvider client={queryClient}>
						<Toaster>
							<UnreadProvider>
								<AppFrame>
									<AgentBatchToasts />
									<Sidebar />
									<main className="min-w-0 md:pl-(--sidebar-w)">
										<ReconnectLine />
										<div className="mx-auto max-w-7xl px-4 py-6 md:px-6">
											<RouteOutlet />
										</div>
									</main>
								</AppFrame>
							</UnreadProvider>
						</Toaster>
						{/* Opt-in: its floating toggle covered content in every shot and judged build (#1101). */}
						{import.meta.env.VITE_QUERY_DEVTOOLS === "1" && (
							<ReactQueryDevtools initialIsOpen={false} />
						)}
					</QueryClientProvider>
				</ThemeProvider>
				<Scripts />
			</body>
		</html>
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
	const isConnectionError = error instanceof ConnectionError;

	if (isConnectionError) {
		return (
			<html lang="en">
				<head>
					<HeadContent />
				</head>
				<body className="bg-canvas font-sans">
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
					<Scripts />
				</body>
			</html>
		);
	}

	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body className="bg-canvas font-sans">
				<TitleBarStrip />
				<div className="flex min-h-screen items-center justify-center">
					<FaultNotice
						place="app"
						error={error}
						onRetry={() => window.location.reload()}
					/>
				</div>
				<Scripts />
			</body>
		</html>
	);
}

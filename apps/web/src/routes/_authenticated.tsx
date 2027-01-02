// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { AgentNames } from "@/components/agent/agent-names";
import { BrowserGuestLayer } from "@/components/run/BrowserGuestLayer";
import { Loading, Problem } from "@/components/shared/State";
import { PanelShell } from "@/components/shell/PanelShell";
import { TerminalDock } from "@/components/terminal/TerminalDock";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { readOperator } from "@/hooks/use-operator";
import { useLiveChanges } from "@/lib/api/live-refresh";
import { orpc } from "@/lib/api/orpc-client";
import {
	ChunkFaults,
	lazyPart,
	useAfterFirstContent,
	useOpenedOnce,
} from "@/lib/lazy";
import { managing } from "@/lib/managing";

// What the first frame does not show loads after it (#1101 category 12).
const AttentionRuntime = lazyPart(() =>
	import("@/components/attention/AttentionRuntime").then(
		(m) => m.AttentionRuntime,
	),
);
const PagesColumn = lazyPart(
	() => import("@/components/settings/PagesColumn").then((m) => m.PagesColumn),
	// Its own width while it loads, so the page beside it never shifts.
	<div className="w-(--pages-w) shrink-0 bg-sidebar" />,
	{
		now: true,
		failed: (retry) => (
			<div
				className="w-(--pages-w) shrink-0 bg-sidebar px-3"
				data-testid="pages-column-failed"
			>
				<Problem text="This list didn't load." onRetry={retry} />
			</div>
		),
	},
);
const RestartNotice = lazyPart(() =>
	import("@/components/shell/RestartNotice").then((m) => m.RestartNotice),
);
const GlobalShortcuts = lazyPart(() =>
	import("@/components/shell/GlobalShortcuts").then((m) => m.GlobalShortcuts),
);
const ShortcutSheet = lazyPart(() =>
	import("@/components/shared/ShortcutSheet").then((m) => m.ShortcutSheet),
);

export const Route = createFileRoute("/_authenticated")({
	beforeLoad: async ({ context, location }) => {
		const whoami = await readOperator(context.queryClient);
		if (!whoami.via) {
			throw redirect({ to: "/pair" });
		}
		// Welcome links to Settings, so it never sends that page back to itself.
		if (/^\/settings(\/|$)/.test(location.pathname)) return;
		// First run opens on its one-time screen; a failed or stalled check never holds the app back.
		const owed = async () => {
			const avail = await context.queryClient.ensureQueryData(
				orpc.projectImport.importAvailable.queryOptions({
					input: {},
					retry: false,
				}),
			);
			if (!avail.available || avail.dismissed) return false;
			const { showFirstRun } = await import("@/lib/first-run-gate");
			return showFirstRun();
		};
		const show = await Promise.race([
			owed().catch(() => false),
			new Promise<false>((r) => setTimeout(r, 3_000, false)),
		]);
		if (show)
			throw redirect({
				href: `/welcome?next=${encodeURIComponent(location.href)}`,
			});
	},
	component: AuthenticatedLayout,
	// At once, so the app's frame stands while the device check runs; the page's own rows wait.
	pendingComponent: PagePending,
	pendingMs: 0,
	pendingMinMs: 0,
});

/** How long a page may take before it shows that it is coming. */
const PENDING_ROWS_MS = 400;

function PagePending() {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setSlow(true), PENDING_ROWS_MS);
		return () => clearTimeout(timer);
	}, []);
	if (!slow) return null;
	return (
		<div className="mx-auto w-full max-w-(--lane-w) px-4 pt-16">
			<Loading rows={5} />
		</div>
	);
}

function AuthenticatedLayout() {
	const [helpOpen, setHelpOpen] = useState(false);
	const openHelp = useCallback(() => setHelpOpen(true), []);
	useLiveChanges();
	const later = useAfterFirstContent();
	const pathname = useLocation({ select: (l) => l.pathname });
	const away = managing(pathname);
	const page = useLocation({
		select: (l) => `${l.pathname}#${(l.search as { tab?: string }).tab ?? ""}`,
	});
	const phone = useMediaQuery(PHONE);
	const helpMounted = useOpenedOnce(helpOpen);
	return (
		<AgentNames>
			{/* Home shows the notice in its own flow (#1101 cat 3). */}
			{later && <RestartNotice skip={pathname === "/new"} />}
			{later && <AttentionRuntime />}
			{later && <GlobalShortcuts onHelp={openHelp} />}
			<PanelShell>
				<div className="flex h-full">
					{away && !phone && <PagesColumn />}
					<div className="h-full min-w-0 flex-1">
						<ChunkFaults>
							<Outlet />
						</ChunkFaults>
					</div>
				</div>
				<TerminalDock managing={away ? page : undefined} />
			</PanelShell>
			<BrowserGuestLayer />
			{helpMounted && (
				<ShortcutSheet open={helpOpen} onOpenChange={setHelpOpen} />
			)}
		</AgentNames>
	);
}

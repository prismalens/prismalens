// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Authenticated Layout Route
 *
 * Pathless layout route that protects all child routes: the browser must be
 * a paired device (`operator.whoami`); the host's own browser pairs through
 * the startup link `pl up` prints (ADR 0004 §8). Anyone else lands on /pair,
 * which explains where a link comes from. There is no account (ADR 0001 §2).
 *
 * SSR is disabled because the check needs the browser's cookies.
 */

import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { PanelShell } from "@/components/shell/PanelShell";
import { TerminalDock } from "@/components/terminal/TerminalDock";
import { useVisitTrail } from "@/hooks/use-back";
import { readOperator } from "@/hooks/use-operator";
import { useLiveChanges } from "@/lib/api/live-refresh";
import { orpc } from "@/lib/api/orpc-client";
import { lazyPart, useAfterFirstContent, useOpenedOnce } from "@/lib/lazy";

// What the first frame does not show loads after it (#1101 category 12).
const AttentionRuntime = lazyPart(() =>
	import("@/components/attention/AttentionRuntime").then(
		(m) => m.AttentionRuntime,
	),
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
	ssr: false,
	beforeLoad: async ({ context, location }) => {
		const whoami = await readOperator(context.queryClient);
		if (!whoami.via) {
			throw redirect({ to: "/pair" });
		}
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
});

function AuthenticatedLayout() {
	const [helpOpen, setHelpOpen] = useState(false);
	const openHelp = useCallback(() => setHelpOpen(true), []);
	useLiveChanges();
	useVisitTrail();
	const later = useAfterFirstContent();
	const pathname = useLocation({ select: (l) => l.pathname });
	const helpMounted = useOpenedOnce(helpOpen);
	return (
		<>
			{/* Home shows the notice in its own flow (#1101 cat 3). */}
			{later && <RestartNotice skip={pathname === "/new"} />}
			{later && <AttentionRuntime />}
			{later && <GlobalShortcuts onHelp={openHelp} />}
			<PanelShell>
				<Outlet />
				<TerminalDock />
			</PanelShell>
			{helpMounted && (
				<ShortcutSheet open={helpOpen} onOpenChange={setHelpOpen} />
			)}
		</>
	);
}

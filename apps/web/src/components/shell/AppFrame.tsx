// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRouterState } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, useLayoutEffect } from "react";
import { Sidebar } from "@/components/Sidebar";
import { ReconnectLine } from "@/components/shell/ReconnectLine";
import { managing } from "@/lib/managing";

/** Everything measures the left bar by `--sidebar-w`; a managing page has none. */
export function AppFrame({ children }: { children?: ReactNode }) {
	const away = useRouterState({ select: (s) => managing(s.location.pathname) });
	return (
		<div
			className="min-h-dvh bg-canvas text-text-1"
			style={away ? ({ "--sidebar-w": "0px" } as CSSProperties) : undefined}
		>
			<Sidebar />
			<main className="min-w-0 md:pl-(--sidebar-w)">
				<ReconnectLine />
				<div className="mx-auto max-w-7xl px-4 py-6 md:px-6">{children}</div>
			</main>
		</div>
	);
}

/**
 * Takes away the frame index.html draws before any script runs (`boot-frame.html`), in the same
 * commit that draws the real one, so the page never shows both or neither. A person already
 * tabbing through it stays on the same control.
 */
export function useBootFrameGone(): void {
	useLayoutEffect(() => {
		const boot = document.getElementById("boot");
		const at = boot?.contains(document.activeElement)
			? document.activeElement?.getAttribute("data-testid")
			: null;
		boot?.remove();
		if (at)
			document
				.querySelector<HTMLElement>(`[data-testid="${at}"]`)
				?.focus({ preventScroll: true });
		document.documentElement.removeAttribute("data-managing");
	}, []);
}

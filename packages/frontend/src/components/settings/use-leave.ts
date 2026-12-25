// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import { managing } from "@/lib/managing";

const KEY = "pl.lastWorkingPage";
const HOME = "/new";
/** Pages outside the app's own frame, and the bare address that forwards to Home. */
const NOT_WORK = /^\/($|welcome|pair|_design)/;

interface Place {
	href: string;
	/** Its step in this tab's history, so going back finds its scroll as it was; null once that is not behind. */
	at: number | null;
}

const stepOf = (l: { state: { __TSR_index?: number } }) =>
	l.state.__TSR_index ?? 0;

function read(): Place | null {
	try {
		return JSON.parse(window.sessionStorage.getItem(KEY) ?? "null");
	} catch {
		return null;
	}
}

function write(place: Place): void {
	try {
		window.sessionStorage.setItem(KEY, JSON.stringify(place));
	} catch {
		// A private window or blocked storage: Back then goes Home.
	}
}

/** Remembers the last page that was not a managing one, for this tab, and what had focus on it. */
export function useLastWorkingPage(): void {
	const router = useRouter();
	useEffect(() => {
		let opener: Element | null = null;
		const keep = (l: typeof router.state.location) => {
			const at = stepOf(l);
			if (managing(l.pathname)) {
				// After the browser's Back the page is ahead, and the next pick here takes its step.
				const last = read();
				if (last?.at != null && last.at >= at) write({ ...last, at: null });
			} else if (!NOT_WORK.test(l.pathname)) write({ href: l.href, at });
		};
		keep(router.state.location);
		const offs = [
			router.subscribe("onBeforeNavigate", (e) => {
				if (
					managing(e.toLocation.pathname) &&
					!managing(e.fromLocation?.pathname ?? "")
				)
					opener = document.activeElement;
			}),
			router.subscribe("onResolved", (e) => keep(e.toLocation)),
			router.subscribe("onRendered", (e) => {
				if (managing(e.toLocation.pathname)) return;
				const to = opener;
				opener = null;
				// The page may have put the focus somewhere itself, such as its message box.
				if (to?.isConnected && document.activeElement === document.body)
					(to as HTMLElement).focus({ preventScroll: true });
			}),
		];
		return () => {
			for (const off of offs) off();
		};
	}, [router]);
}

/** Back from a managing page to the working page before it, or Home; Escape does the same. */
export function useLeave(): () => void {
	const router = useRouter();
	const leave = useCallback(() => {
		const from = read();
		const steps =
			from?.at == null ? 0 : from.at - stepOf(router.state.location);
		if (steps < 0) router.history.go(steps);
		else router.history.push(from?.href ?? HOME);
	}, [router]);
	useEffect(
		() =>
			listenKeys((e) => {
				if (e.key !== "Escape" || e.defaultPrevented) return;
				// A field, a menu or a dialog takes Escape for itself.
				if (
					(e.target as Element | null)?.closest?.(
						"input, textarea, select, [contenteditable], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
					)
				)
					return;
				leave();
			}),
		[leave],
	);
	return leave;
}

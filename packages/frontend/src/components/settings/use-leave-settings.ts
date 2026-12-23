// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { listenKeys } from "@/hooks/use-global-shortcuts";

const KEY = "pl.settings.from";
const inSettings = (path: string) => /^\/settings(\/|$)/.test(path);

/** Where the person was before Settings; kept for the tab, so a reload in Settings still leads back. */
function cameFrom(before: { pathname: string; href: string } | undefined) {
	try {
		if (before && !inSettings(before.pathname))
			window.sessionStorage.setItem(KEY, before.href);
		return window.sessionStorage.getItem(KEY) ?? "/";
	} catch {
		return before && !inSettings(before.pathname) ? before.href : "/";
	}
}

/** Leaves Settings for where it was opened from; Escape does it too, once nothing nearer takes the key. */
export function useLeaveSettings(): () => void {
	const router = useRouter();
	// While Settings first draws, the router still names the page before it as resolved.
	const [from] = useState(() => cameFrom(router.state.resolvedLocation));
	const leave = useCallback(() => router.history.push(from), [router, from]);
	useEffect(
		() =>
			listenKeys((e) => {
				if (e.key !== "Escape" || e.defaultPrevented) return;
				const at = e.target as Element | null;
				if (at?.closest("input, textarea, select, [role=dialog], [role=menu]"))
					return;
				leave();
			}),
		[leave],
	);
	return leave;
}

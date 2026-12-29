// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useLocation } from "@tanstack/react-router";

/** The thread on the page: its own page, a run's page, or one a page names in `?thread=`. */
export function useCurrentThread(): string | null {
	// Selected fields only: a thread page's own search (a diff file pick) must not redraw the list.
	const pathname = useLocation({ select: (l) => l.pathname });
	const named = useLocation({
		select: (l) => (l.search as { thread?: string } | undefined)?.thread,
	});
	return (
		named ??
		/^\/threads\/([0-9a-f-]{36})/.exec(pathname)?.[1] ??
		/\/runs\/([0-9a-f-]{36})/.exec(pathname)?.[1] ??
		null
	);
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

/** A link with a row's anchor lands on it: scroll there once the page has drawn it. */
export function useLandOnHash() {
	const frame = useRef<HTMLDivElement>(null);
	const hash = useLocation({ select: (l) => l.hash });
	useEffect(() => {
		const root = frame.current;
		if (!hash || !root) return;
		let landed: HTMLElement | null = null;
		let off = 0;
		const clear = () => landed?.removeAttribute("data-landed");
		const land = () => {
			const row = document.getElementById(hash);
			if (!row || !root.contains(row)) return;
			observer.disconnect();
			landed = row;
			// A section taller than the page starts at its top, not in its middle.
			row.scrollIntoView({
				block: row.offsetHeight > root.clientHeight ? "start" : "center",
			});
			row.setAttribute("data-landed", "");
			off = window.setTimeout(clear, 2000);
		};
		// A lazy settings page may mount after the router has applied the hash.
		const observer = new MutationObserver(land);
		observer.observe(root, { childList: true, subtree: true });
		land();
		return () => {
			observer.disconnect();
			window.clearTimeout(off);
			clear();
		};
	}, [hash]);
	return frame;
}

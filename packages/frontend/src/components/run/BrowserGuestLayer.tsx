// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CSSProperties, useEffect, useRef } from "react";
import { desktopBridge, type GuestSlot, LEAVE_HINT } from "@/lib/desktop";
import { setGuestFocus, setHeldGuests, useGuests } from "@/lib/guest-slots";

const SHOWN: CSSProperties = {
	positionAnchor: "--browser-slot",
	positionVisibility: "anchors-visible",
	left: "anchor(left, 0px)",
	top: "anchor(top, 0px)",
	width: "anchor-size(width, 0px)",
	height: "anchor-size(height, 0px)",
};

/** A page nobody sees still needs a size and a place in the window, or it stops painting (#1411). */
const parked = (size: { width: number; height: number }): CSSProperties => ({
	left: 0,
	top: 0,
	...size,
	opacity: 0.01,
	pointerEvents: "none",
	zIndex: -1,
});

/** Every browser tab the desktop's window holds: the pane's in its slot, the rest behind the page. */
export function BrowserGuestLayer() {
	const browser = desktopBridge()?.browser;
	const { held, shown } = useGuests();
	useEffect(() => {
		if (!browser) return;
		const off = browser.onGuests(setHeldGuests);
		return () => {
			off();
			setHeldGuests([]);
		};
	}, [browser]);
	return held.map((g) => (
		<Guest key={g.token} guest={g} shown={g.tab === shown} />
	));
}

function Guest({ guest, shown }: { guest: GuestSlot; shown: boolean }) {
	const view = useRef<HTMLWebViewElement>(null);
	const size = useRef({
		width: Math.min(1280, window.innerWidth),
		height: Math.min(800, window.innerHeight),
	});
	const browser = desktopBridge()?.browser;

	useEffect(() => {
		const el = view.current;
		if (!el || !shown) return;
		const observer = new ResizeObserver(([e]) => {
			const { width, height } = e?.contentRect ?? { width: 0, height: 0 };
			if (width > 0 && height > 0) size.current = { width, height };
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [shown]);

	useEffect(
		() =>
			browser?.onPress((tab) => {
				if (tab !== guest.tab) return;
				view.current?.dispatchEvent(
					new PointerEvent("pointerdown", {
						bubbles: true,
						pointerType: "mouse",
					}),
				);
			}),
		[browser, guest.tab],
	);
	useEffect(() => () => setGuestFocus(guest.tab, false), [guest.tab]);

	return (
		<webview
			aria-description={LEAVE_HINT}
			aria-hidden={!shown || undefined}
			tabIndex={shown ? undefined : -1}
			ref={view}
			className="fixed overflow-hidden rounded-surface"
			data-testid="browser-guest"
			data-tab={guest.tab}
			data-shown={shown}
			onFocus={() => setGuestFocus(guest.tab, true)}
			onBlur={() => setGuestFocus(guest.tab, false)}
			style={{
				...(shown ? SHOWN : parked(size.current)),
				colorScheme: "light",
				backgroundColor: "var(--browser-guest-surface)",
			}}
			src={`about:blank#${guest.token}`}
		/>
	);
}

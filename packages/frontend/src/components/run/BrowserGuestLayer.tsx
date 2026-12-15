// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef, useState } from "react";
import { desktopBridge, LEAVE_HINT } from "@/lib/desktop";

export function BrowserGuestLayer() {
	const browser = desktopBridge()?.browser;
	const [token, setToken] = useState<string | null>(null);
	const guest = useRef<HTMLWebViewElement>(null);

	useEffect(() => browser?.onGuest(setToken), [browser]);
	useEffect(
		() =>
			browser?.onPress(() => {
				guest.current?.dispatchEvent(
					new PointerEvent("pointerdown", {
						bubbles: true,
						pointerType: "mouse",
					}),
				);
			}),
		[browser],
	);

	return token ? (
		<webview
			key={token}
			aria-description={LEAVE_HINT}
			ref={guest}
			className="fixed overflow-hidden rounded-surface"
			style={{
				positionAnchor: "--browser-slot",
				positionVisibility: "anchors-visible",
				left: "anchor(left, 0px)",
				top: "anchor(top, 0px)",
				width: "anchor-size(width, 0px)",
				height: "anchor-size(height, 0px)",
				colorScheme: "light",
				backgroundColor: "var(--browser-guest-surface)",
			}}
			src={`about:blank#${token}`}
		/>
	) : null;
}

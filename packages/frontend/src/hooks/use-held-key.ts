// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useState } from "react";
import { listenKeys } from "./use-global-shortcuts";

/** True while a modifier is held down; leaving the window lets go of it. */
export function useHeldKey(key: "Alt", enabled = true): boolean {
	const [held, setHeld] = useState(false);
	useEffect(() => {
		if (!enabled) return;
		const off = () => setHeld(false);
		const up = (e: KeyboardEvent) => e.key === key && off();
		const stop = listenKeys((e) => e.key === key && setHeld(true));
		window.addEventListener("keyup", up);
		window.addEventListener("blur", off);
		return () => {
			stop();
			window.removeEventListener("keyup", up);
			window.removeEventListener("blur", off);
			off();
		};
	}, [key, enabled]);
	return held;
}

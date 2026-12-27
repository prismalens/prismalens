// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import { listenKeys } from "./use-global-shortcuts";

// Held outside the component: a card mounted while the key is down must know it.
let held: string | null = null;
let listening = false;
const readers = new Set<() => void>();
const set = (key: string | null) => {
	held = key;
	for (const read of readers) read();
};

function subscribe(read: () => void) {
	if (!listening) {
		listening = true;
		listenKeys((e) => e.key === "Alt" && set("Alt"));
		listenKeys((e) => e.key === "Alt" && set(null), { type: "keyup" });
		window.addEventListener("blur", () => set(null));
	}
	readers.add(read);
	return () => {
		readers.delete(read);
	};
}

/** True while a modifier is held down; leaving the window lets go of it. */
export function useHeldKey(key: "Alt", enabled = true): boolean {
	return useSyncExternalStore(
		subscribe,
		() => enabled && held === key,
		() => false,
	);
}

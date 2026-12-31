// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";

// In memory alone: every start of the app finds Settled closed, while a drawer that opens
// again finds it as it was left.
let open = false;
const heard = new Set<() => void>();
const hear = (f: () => void) => {
	heard.add(f);
	return () => heard.delete(f);
};

export function setSettledOpen(to: boolean) {
	open = to;
	for (const f of heard) f();
}

export const useSettledOpen = () =>
	useSyncExternalStore(
		hear,
		() => open,
		() => false,
	);

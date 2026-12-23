// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useSyncExternalStore } from "react";
import type { GuestSlot } from "./desktop";

/** Which tabs this window holds, and which one its browser pane shows (#1411). */
interface Guests {
	held: readonly GuestSlot[];
	shown: string | null;
	focused: string | null;
}

let state: Guests = { held: [], shown: null, focused: null };
const listeners = new Set<() => void>();
const set = (next: Partial<Guests>) => {
	state = { ...state, ...next };
	for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};
const read = () => state;

export const setHeldGuests = (held: readonly GuestSlot[]) => set({ held });

export function setGuestFocus(tab: string, on: boolean): void {
	if (on) set({ focused: tab });
	else if (state.focused === tab) set({ focused: null });
}

/** The pane's slot is on screen for `tab`, until the returned call. */
export function showGuest(tab: string): () => void {
	set({ shown: tab });
	return () => {
		if (state.shown === tab) set({ shown: null });
	};
}

export const useGuests = (): Guests =>
	useSyncExternalStore(subscribe, read, read);

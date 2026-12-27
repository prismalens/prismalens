// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useRef } from "react";
import { coarsePointer } from "@/lib/coarse-pointer";
import { type ReadingPlace, threadView } from "@/lib/reading-place";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";

/** The item a `#item-<key>` link opens a thread at, if any. */
export function itemFromHash(): string | undefined {
	if (typeof window === "undefined") return undefined;
	const m = /^#item-(.+)$/.exec(window.location.hash);
	return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

let sent: string | null = null;

/** A first message opened thread `id`: its box takes the next words. Touch is left out, as focus there raises the keyboard. */
export function openedBySend(id: string) {
	sent = coarsePointer() ? null : id;
}

/** Whether the thread now opening is the one a send just made; any other one forgets it. */
export function wasOpenedBySend(id: string): boolean {
	if (sent !== id) sent = null;
	return sent === id;
}

/**
 * Where a thread opens: at a linked item, else where you left off reading, else at its
 * first unseen event (#1101 category 3); the server takes that too when a rewind took the place away.
 */
export function threadLanding(id: string): {
	at?: string;
	position?: string;
} {
	const linked = itemFromHash();
	if (linked) return { at: linked };
	const at = threadView(id).place?.key;
	return { ...(at ? { at } : {}), position: "unread" };
}

/**
 * The place you left, or null once the server opened the thread elsewhere: the place is gone,
 * or the thread waits on an ask and opens at its end.
 */
export function useKeptPlace(
	left: ReadingPlace | null,
	win: Pick<ThreadWindow, "source" | "landing"> | null,
): ReadingPlace | null {
	const found = useRef<boolean | null>(null);
	if (left && found.current === null && win?.source === "server")
		found.current = win.landing === left.key;
	return found.current === false ? null : left;
}

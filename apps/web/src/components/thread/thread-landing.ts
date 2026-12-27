// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AnyHost } from "@/lib/host/session";
import { useRef } from "react";
import { type ReadingPlace, threadView } from "@/lib/reading-place";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";

/** The item a `#item-<key>` link opens a thread at, if any. */
export function itemFromHash(): string | undefined {
	if (typeof window === "undefined") return undefined;
	const m = /^#item-(.+)$/.exec(window.location.hash);
	return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

/** A touch screen, where moving focus into a text box raises the keyboard. */
export const coarsePointer = (): boolean =>
	!!globalThis.matchMedia?.("(pointer: coarse)").matches;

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
export function threadLanding(
	host: AnyHost,
	id: string,
): {
	at?: string;
	position?: string;
} {
	const linked = itemFromHash();
	if (linked) return { at: linked };
	const at = threadView(host, id).place?.key;
	return { ...(at ? { at } : {}), position: "unread" };
}

/**
 * The place you left, or null once the server's first page shows it is gone, so the thread
 * lands where the server opened it and nothing you skipped counts as read.
 */
export function useKeptPlace(
	left: ReadingPlace | null,
	win: Pick<ThreadWindow, "source" | "items"> | null,
): ReadingPlace | null {
	const found = useRef<boolean | null>(null);
	if (left && found.current === null && win?.source === "server")
		found.current = win.items.some((i) => i.key === left.key);
	return found.current === false ? null : left;
}

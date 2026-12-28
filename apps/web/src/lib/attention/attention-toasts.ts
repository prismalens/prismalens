// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useCallback, useEffect, useRef } from "react";
import { dataOf, TOAST_TYPE, type ToastData, toaster } from "@/lib/toast";

/** One toast for another thread's event, beside the notices in the app's one queue. */
export interface AttentionToast {
	id: string;
	title: string;
	body: string;
	threadId: string;
	tone: keyof typeof TOAST_TYPE;
}

let opener: ((threadId: string, eventId: string) => void) | null = null;

/** Takes the attention toasts that `keep` does not name off the screen. */
export function keepAttentionToasts(keep: (id: string) => boolean): void {
	for (const t of toaster.toasts())
		if (dataOf(t).kind === "thread" && !keep(t.id)) toaster.dismiss(t.id);
}

/** Shows it until it is opened or closed, in place of the attention toast before it. */
export function showAttentionToast(t: AttentionToast): void {
	toaster({
		id: t.id,
		title: t.title,
		description: t.body || undefined,
		type: TOAST_TYPE[t.tone],
		duration: Number.POSITIVE_INFINITY,
		priority: "polite",
		data: { kind: "thread", threadId: t.threadId } satisfies ToastData,
	});
	keepAttentionToasts((id) => id === t.id);
}

export function openAttentionToast(id: string, threadId: string): void {
	toaster.dismiss(id);
	opener?.(threadId, id);
}

/**
 * Owns how a pressed toast opens its thread while mounted, and returns how to raise one.
 * Unmounting takes the toasts it raised with it, since none could open; a later owner's stay.
 */
export function useAttentionToastOwner(
	open: (threadId: string, eventId: string) => void,
): (t: AttentionToast) => void {
	useEffect(() => {
		opener = open;
		return () => {
			opener = null;
		};
	}, [open]);
	const raised = useRef(new Set<string>());
	useEffect(() => {
		const mine = raised.current;
		return () => keepAttentionToasts((id) => !mine.has(id));
	}, []);
	return useCallback((t) => {
		raised.current.add(t.id);
		showAttentionToast(t);
	}, []);
}

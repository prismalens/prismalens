// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Toaster, ToastOptions } from "@ui-sdk/core/toast";

/** A button on a notice: Retry, Open, Undo, Save as a file. */
export interface ToastButton {
	label: string;
	onClick: () => void;
	testId?: string;
	/** What a screen reader hears with the notice, where the label alone says too little. */
	says?: string;
	/** Drawn as the app's secondary button instead of the notice's own chip. */
	secondary?: boolean;
}

export interface ToastInput {
	title: string;
	description?: string;
	/** Default: it went well. Neutral: nothing was done yet. Destructive: it failed. */
	variant?: "default" | "neutral" | "destructive";
	action?: ToastButton;
	/** 4 s, or 8 s with a button, unless given. */
	duration?: number;
	/** It closed on its own time, by its button or by the person; not by `dismiss` or a newer notice. */
	onClosed?: () => void;
}

/** What each toast carries for its drawing: a notice, or another thread's event. */
export type ToastData =
	| { kind: "notice"; button?: ToastButton }
	| { kind: "thread"; threadId: string };

export const TOAST_TYPE = {
	default: "success",
	neutral: "info",
	destructive: "error",
} as const;

type Raised = Omit<ToastOptions<string>, "id" | "onDismiss"> & {
	data: ToastData;
	onDismiss?: () => void;
};
type Waiting = Raised & { id: string };

let ids = 0;
let waiting: readonly Waiting[] = [];
let sdk: Toaster | null = null;
const listeners = new Set<() => void>();
const changed = () => {
	for (const l of listeners) l();
};

/**
 * The app's one queue, newest first. Every page loads this file, so it imports only types from
 * the UI SDK: toasts wait here until `toast-layer`, loaded after first content, takes them over.
 */
export const toaster = {
	/** Shows a toast, or updates the one with this id. */
	raise(t: Raised, id = `t${++ids}`): string {
		if (sdk) return sdk({ ...t, id });
		const next = { ...t, id };
		waiting = waiting.some((w) => w.id === id)
			? waiting.map((w) => (w.id === id ? next : w))
			: [next, ...waiting];
		changed();
		return id;
	},
	/** Closes one toast, or every toast without an id. */
	dismiss(id?: string): void {
		if (sdk) {
			sdk.dismiss(id);
			return;
		}
		for (const t of waiting) {
			if (id !== undefined && t.id !== id) continue;
			t.onDismiss?.();
			waiting = waiting.filter((w) => w.id !== t.id);
			changed();
		}
	},
	toasts: () => sdk?.toasts() ?? waiting,
	subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	/** Hands the waiting toasts to the SDK's queue, which holds every toast from then on. */
	drawWith(queue: Toaster): Toaster {
		for (const t of [...waiting].reverse()) queue(t);
		waiting = [];
		sdk = queue;
		queue.subscribe(changed);
		changed();
		return queue;
	},
};

export const dataOf = (t: { data?: unknown }) => t.data as ToastData;
const notices = () =>
	toaster.toasts().filter((t) => dataOf(t).kind === "notice");

let shown: { dismiss: () => void } | null = null;

/** Shows a notice in place of the one before it: at most one at a time. */
export function toast({
	variant = "default",
	action,
	duration,
	onClosed,
	...words
}: ToastInput) {
	const before = shown;
	let ours = false;
	const id = toaster.raise({
		...words,
		type: TOAST_TYPE[variant],
		duration: duration ?? (action ? 8000 : 4000),
		priority: "assertive",
		...(action && {
			// No returned Promise: the notice closes on the press, not once its work is done.
			action: { label: action.label, onAction: () => void action.onClick() },
		}),
		data: { kind: "notice", button: action },
		onDismiss: () => {
			if (!ours) onClosed?.();
		},
	});
	const mine = {
		id,
		dismiss: () => {
			ours = true;
			toaster.dismiss(id);
		},
	};
	shown = mine;
	before?.dismiss();
	return mine;
}

/** Calls back once no notice is left and nothing else took its place in the same step. */
export function onToastsClosed(cb: () => void): void {
	let open = false;
	toaster.subscribe(() => {
		const was = open;
		open = notices().length > 0;
		if (was && !open) queueMicrotask(() => !notices().length && cb());
	});
}

/** Whether a notice with this title is on screen now. */
export const showing = (title: string): boolean =>
	notices().some((t) => t.title === title);

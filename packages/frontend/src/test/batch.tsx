// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { ToastLayer } from "@/components/ui/toast-layer";
import { TOAST_SLOT_ID } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";

/**
 * The app's toast list, mounted at once. The layer looks for its slot as it
 * mounts, so the slot is in the page before the render.
 */
export function Toasts({ children }: { children: ReactNode }) {
	if (!document.getElementById(TOAST_SLOT_ID)) {
		const slot = document.createElement("div");
		slot.id = TOAST_SLOT_ID;
		document.body.appendChild(slot);
	}
	return (
		<>
			{children}
			<ToastLayer />
		</>
	);
}

/** An Undo deadline still ahead, short enough for a browser timer. */
export const later = () => new Date(Date.now() + 60_000).toISOString();

export const BATCH = "11111111-1111-4111-8111-111111111111";
export const BATCH_2 = "22222222-2222-4222-8222-222222222222";
export const THREAD = "33333333-3333-4333-8333-333333333333";

export const counted = (action: "stop" | "delete", threads: number) => ({
	batchId: BATCH,
	action,
	threads,
	sideQuestions: 0,
	waiting: 0,
	editing: 0,
	running: 0,
	runningThreads: [],
	subagents: 0,
	worktrees: [],
});

export function applied(
	action: "stop" | "delete",
	outcome: "done" | "refused" = "done",
) {
	return {
		batchId: BATCH,
		action,
		outcomes: [
			{
				id: THREAD,
				title: "Fix login",
				outcome,
				...(outcome === "done" ? {} : { reason: "The host refused" }),
			},
		],
		done: outcome === "done" ? 1 : 0,
		undoUntil: outcome === "done" && action === "delete" ? later() : null,
	};
}

/** A route that fails with this message. */
export const refuse = (message: string) => () => {
	throw new Error(message);
};

export const byId = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const region = () =>
	document.querySelector('[role="region"]')?.textContent ?? "";
export const settle = (ms = 100) =>
	act(async () => new Promise((r) => setTimeout(r, ms)));
/** Waits inside `act`, so a read that lands meanwhile updates React there too. */
export const until = async (ready: () => boolean, ms = 10_000) => {
	const deadline = Date.now() + ms;
	while (!ready() && Date.now() < deadline) await settle(10);
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
export const press = async (el: HTMLElement | null) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => el.click());
	await settle();
};
/** The toast list lives in module memory: leave it holding one closed, empty toast. */
export const clearToasts = () => act(async () => toast({}).dismiss());

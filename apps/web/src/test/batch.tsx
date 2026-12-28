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

export const BATCH = "11111111-1111-4111-8111-111111111111";
export const THREAD = "33333333-3333-4333-8333-333333333333";

export const counted = (over: object = {}) => ({
	batchId: BATCH,
	action: "delete",
	threads: 1,
	sideQuestions: 0,
	waiting: 0,
	editing: 0,
	running: 0,
	runningThreads: [],
	subagents: 0,
	worktrees: [],
	...over,
});

export function applied(outcome: "done" | "skipped" = "done") {
	return {
		batchId: BATCH,
		action: "delete",
		outcomes: [
			{
				id: THREAD,
				title: "Fix login",
				outcome,
				...(outcome === "done" ? {} : { reason: "It was already deleted." }),
			},
		],
		done: outcome === "done" ? 1 : 0,
		undoUntil:
			outcome === "done" ? new Date(Date.now() + 8_000).toISOString() : null,
	};
}

/** One schedule of the thread, as `GET /schedules` lists it. */
export const threadSchedule = (
	n: number,
	createdBy: "user" | "agent",
	threadId: string = THREAD,
) => ({
	job: {
		id: `job-${createdBy}-${n}`,
		name: `Check ${n}`,
		schedule: "0 9 * * *",
		recurrence: { type: "cron", expr: "0 9 * * *", timezone: "UTC" },
		missedPolicy: "run_once",
		prompt: "Check it",
		recurring: true,
		createdBy,
		skipIfBusy: false,
		paused: null,
		next: null,
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-01-01T00:00:00.000Z",
	},
	description: null,
	threadId,
	title: "Fix login",
	repositoryId: null,
	repositoryName: null,
	fault: null,
});

export const scheduleList = (inThreads: object[] = []) => ({
	canEdit: true,
	schedules: [],
	inThreads,
});

export const byId = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const region = () =>
	document.querySelector('[role="region"]')?.textContent ?? "";
export const press = async (el: HTMLElement | null) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => el.click());
};
/** The toast list lives in module memory: leave it holding one closed, empty toast. */
export const clearToasts = () => act(async () => toast({}).dismiss());

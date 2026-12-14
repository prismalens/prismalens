// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Presence: the launcher polls the investigations list and raises one native
 * notification per investigation that has just finished. Pure diff, so the
 * poll cadence and the notification API stay out of the test.
 */

export type InvestigationStatus =
	| "pending"
	| "running"
	| "completed"
	| "failed"
	| "cancelled";

export interface InvestigationSummary {
	id: string;
	summary: string | null;
	status: InvestigationStatus;
	incidentId?: string;
	/** `INC-n` in a notification; absent from an older backend. */
	incidentNumber?: number;
	/** Set while the agent waits on an Approve or Deny (#673 w21). */
	awaitingApprovalAt?: string | null;
	/** What the thread owes: a chat an answer, an investigation a report (#1020). */
	kind?: "chat" | "report";
}

export const FINISHED: ReadonlySet<InvestigationStatus> = new Set([
	"completed",
	"failed",
]);

export interface FinishedInvestigation {
	id: string;
	summary: string | null;
	status: "completed" | "failed";
	incidentId?: string;
	kind?: "chat" | "report";
}

/**
 * The investigations that were not finished at the last poll and are now, with `current`
 * newest first. One unseen at the last poll counts only above every one seen then: created
 * since, so a thread finishing between two polls is still news, and older history is not.
 */
export function newlyFinished(
	previous: ReadonlyMap<string, InvestigationStatus>,
	current: readonly InvestigationSummary[],
): FinishedInvestigation[] {
	const out: FinishedInvestigation[] = [];
	let created = true;
	for (const inv of current) {
		const before = previous.get(inv.id);
		if (before !== undefined) created = false;
		if (!FINISHED.has(inv.status)) continue;
		if (before === undefined ? !created : FINISHED.has(before)) continue;
		out.push({
			id: inv.id,
			summary: inv.summary,
			status: inv.status as "completed" | "failed",
			incidentId: inv.incidentId,
			...(inv.kind ? { kind: inv.kind } : {}),
		});
	}
	return out;
}

export function snapshot(
	current: readonly InvestigationSummary[],
): Map<string, InvestigationStatus> {
	return new Map(current.map((i) => [i.id, i.status]));
}

export function notificationText(inv: FinishedInvestigation): {
	title: string;
	body: string;
} {
	const body = inv.summary ?? "";
	// Worded by what the thread owes; an older backend sends no kind, and only reports then.
	if (inv.kind === "chat")
		return inv.status === "completed"
			? { title: "Thread answered", body }
			: { title: "Thread failed", body };
	return inv.status === "completed"
		? { title: "Report ready", body }
		: { title: "Report failed", body };
}

export interface Ask {
	id: string;
	incidentId?: string;
	incidentNumber?: number;
	since: string;
}

/**
 * The runs that started waiting on an approval since the last poll, keyed by
 * when they started, so a second ask on the same run notifies again (#673 w21).
 * On the first poll nothing is announced, as with finished runs.
 */
export function newlyAsking(
	previous: ReadonlyMap<string, string>,
	current: readonly InvestigationSummary[],
): Ask[] {
	const out: Ask[] = [];
	for (const inv of current) {
		const since = inv.awaitingApprovalAt;
		if (!since || previous.get(inv.id) === since) continue;
		out.push({
			id: inv.id,
			incidentId: inv.incidentId,
			incidentNumber: inv.incidentNumber,
			since,
		});
	}
	return out;
}

/** Each waiting run by when it started waiting. */
export function askSnapshot(
	current: readonly InvestigationSummary[],
): Map<string, string> {
	const out = new Map<string, string>();
	for (const i of current)
		if (i.awaitingApprovalAt) out.set(i.id, i.awaitingApprovalAt);
	return out;
}

export function askNotificationText(ask: Ask): { title: string; body: string } {
	const which =
		ask.incidentNumber !== undefined ? `INC-${ask.incidentNumber}` : "A run";
	return {
		title: `${which} is waiting for your approval`,
		body: "The agent asked before a tool call. Approve or deny it in the conversation; no answer in 10 minutes denies it.",
	};
}

/** How many investigations are queued or running, for the tray. */
export function runningCount(current: readonly InvestigationSummary[]): number {
	return current.filter((i) => i.status === "pending" || i.status === "running")
		.length;
}

/** Where a run's notification opens: the run in its incident's conversation. */
export function runPath(run: { id: string; incidentId?: string }): string {
	return run.incidentId
		? `/incidents/${run.incidentId}/conversation?thread=${run.id}`
		: `/threads/${run.id}`;
}

/** The part of an Electron Notification `holdUntilClicked` uses. */
export interface Clickable {
	once(event: "click", listener: () => void): unknown;
}

type Notice = { title: string; body: string };
type Notify = (text: Notice, click: () => void) => void;

export function createNotifier(
	platform: NodeJS.Platform,
	tray: Pick<Electron.Tray, "on" | "displayBalloon" | "removeBalloon">,
	Notification: typeof Electron.Notification,
): Notify {
	if (platform !== "win32") {
		const held = new Set<Electron.Notification>();
		return (text, click) => {
			if (!Notification.isSupported()) return;
			const notice = new Notification(text);
			notice.on("click", click);
			holdUntilClicked(held, notice);
			notice.show();
		};
	}

	const queue: { text: Notice; click: () => void }[] = [];
	let shown = false;
	let timer: NodeJS.Timeout;
	function advance() {
		clearTimeout(timer);
		shown = false;
		queue.shift();
		if (queue.length) queueMicrotask(display);
	}
	function display() {
		const current = queue[0];
		if (!current) return;
		const { title, body } = current.text;
		timer = setTimeout(() => {
			console.warn(
				"Windows did not show the tray notification within 10 seconds",
			);
			advance();
			try {
				tray.removeBalloon();
			} catch (error) {
				console.warn("Cannot remove tray notification", error);
			}
		}, 10_000);
		try {
			tray.displayBalloon({ title, content: body, iconType: "info" });
		} catch (error) {
			console.warn("Cannot show tray notification", error);
			advance();
		}
	}
	tray.on("balloon-show", () => {
		clearTimeout(timer);
		shown = true;
	});
	tray.on("balloon-click", () => {
		if (!shown) return;
		const current = queue[0];
		advance();
		current?.click();
	});
	tray.on("balloon-closed", () => {
		if (shown) advance();
	});
	return (text, click) => {
		if (queue.push({ text, click }) === 1) display();
	};
}

export function holdUntilClicked<N extends Clickable>(
	held: Set<N>,
	n: N,
	cap = 25,
): void {
	held.add(n);
	n.once("click", () => held.delete(n));
	for (const old of held) {
		if (held.size <= cap) break;
		held.delete(old);
	}
}

/** The part of a BrowserWindow `reveal` uses. */
export interface Revealable {
	isMinimized(): boolean;
	restore(): void;
	show(): void;
	focus(): void;
}

/** A minimized window needs restore() before focus() brings it up. */
export function reveal(win: Revealable): void {
	if (win.isMinimized()) win.restore();
	win.show();
	win.focus();
}

/** `run`, skipped while its last call is still pending. */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
	let pending = false;
	return async () => {
		if (pending) return;
		pending = true;
		try {
			await run();
		} finally {
			pending = false;
		}
	};
}

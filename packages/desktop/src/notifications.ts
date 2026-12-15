// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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

/** How many investigations are queued or running, for the tray. */
export function runningCount(current: readonly InvestigationSummary[]): number {
	return current.filter((i) => i.status === "pending" || i.status === "running")
		.length;
}

/** The part of an Electron Notification `holdUntilClicked` uses. */
export interface Clickable {
	once(event: "click", listener: () => void): unknown;
}

type Notice = { title: string; body: string; silent?: boolean };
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
			tray.displayBalloon({
				title,
				content: body,
				iconType: "info",
				...(current.text.silent === undefined
					? {}
					: { noSound: current.text.silent }),
			});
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

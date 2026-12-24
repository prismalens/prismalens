// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The box's states (#673): a draft run, a live run, a stopped run that can
 * continue to its report, an ended run whose session reopens, or an ended
 * run whose agent kept no session.
 */
export type ComposerMode = "draft" | "live" | "continue" | "resume" | "ended";

export type ComposerKeyAction =
	"investigate" | "queue" | "now" | "stop" | "blur" | null;

export interface ComposerKey {
	key: string;
	shiftKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey?: boolean;
	isComposing?: boolean;
}

/** Modes whose text goes to the run's own session. */
export function talksToSession(mode: ComposerMode): boolean {
	return mode === "live" || mode === "continue" || mode === "resume";
}

/**
 * What a key does in the box. Enter queues for the agent's next pause and
 * Ctrl/Cmd+Enter sends now; in a draft Enter starts the run. Esc stops a
 * working agent, else lets go of the box. Shift+Enter is a newline.
 */
export function composerKeyAction(
	e: ComposerKey,
	mode: ComposerMode,
	turnInFlight = mode === "live",
): ComposerKeyAction {
	if (e.isComposing) return null;
	if (e.key === "Escape") return turnInFlight ? "stop" : "blur";
	if (e.key !== "Enter" || e.shiftKey || e.altKey) return null;
	if (!talksToSession(mode)) return "investigate";
	return e.ctrlKey || e.metaKey ? "now" : "queue";
}

/** A DOM key as the box reads it; some browsers end an IME composition with key code 229 alone. */
export const composerKeyOf = (
	e: KeyboardEvent,
	composing = false,
): ComposerKey => ({
	key: e.key,
	shiftKey: e.shiftKey,
	ctrlKey: e.ctrlKey,
	metaKey: e.metaKey,
	altKey: e.altKey,
	isComposing: composing || e.isComposing || e.keyCode === 229,
});

/** The line at `index` is inside an open or unclosed fenced block (not on its closing line). */
export function fenceAt(
	lines: readonly string[],
	index: number,
): { closed: boolean } | null {
	let fence: string | null = null;
	let openAt = -1;
	for (const [i, line] of lines.entries()) {
		const bar = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1];
		if (!bar) continue;
		if (fence === null) {
			fence = bar;
			openAt = i;
		} else if (
			bar[0] === fence[0] &&
			bar.length >= fence.length &&
			!line.trim().slice(bar.length).trim()
		) {
			if (index >= openAt && index < i) return { closed: true };
			fence = null;
		}
		if (i >= index && fence === null) break;
	}
	return fence !== null && index >= openAt ? { closed: false } : null;
}

/** Enter with no modifier: a new line inside a fenced block, else a send. */
export const isPlainEnter = (e: ComposerKey): boolean =>
	e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

/** What a key sends from a plain message box, by the editor's rules; null leaves it to the field. */
export function plainBoxSend(
	e: KeyboardEvent,
	field: HTMLTextAreaElement,
	mode: ComposerMode,
): { now: boolean } | null {
	const key = composerKeyOf(e);
	const action = composerKeyAction(key, mode);
	if (!action || action === "stop" || action === "blur") return null;
	const line =
		field.value.slice(0, field.selectionStart).split("\n").length - 1;
	if (isPlainEnter(key) && fenceAt(field.value.split("\n"), line)) return null;
	return { now: action === "now" };
}

/** The box's mode from the selected run; null is the draft. */
export function composerMode(
	run: { live: boolean; continuable?: boolean; resumable?: boolean } | null,
): ComposerMode {
	if (!run) return "draft";
	if (run.live) return "live";
	if (run.continuable) return "continue";
	return run.resumable ? "resume" : "ended";
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type FocusEvent,
	type PointerEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { keyFocus } from "@/components/shared/Hint";
import type { WaitingMessage } from "@/lib/investigation-events";

export interface StillRow {
	message: WaitingMessage;
	/** It left the line while the list was held still; its place stays. */
	gone: boolean;
}

/** The first `max`, and the one being edited wherever it stands. */
const pick = (
	live: readonly WaitingMessage[],
	max: number,
	keep: (m: WaitingMessage) => boolean,
) => live.filter((m, i) => i < max || keep(m));

/**
 * The rows on screen. They stay where they are while the pointer or the keyboard is on the list, so
 * a press never lands on another message; the list catches up once it is left.
 */
export function useStillRows(
	live: readonly WaitingMessage[],
	max: number,
	keep: (m: WaitingMessage) => boolean,
) {
	const [still, setStill] = useState<{
		max: number;
		rows: readonly WaitingMessage[];
	} | null>(null);
	const at = useRef({ pointer: false, focus: false });
	const box = useRef<HTMLDivElement>(null);
	const focused = useRef<string | null>(null);
	const now = pick(live, max, keep);
	// Opening or closing the rest is the reader's own move: the rows are taken again.
	const shown = still?.max === max ? still.rows : now;
	if (still && still.max !== max) setStill({ max, rows: now });
	const rows: StillRow[] = shown.map((m) => {
		const same = live.find((x) => x.key === m.key);
		return { message: same ?? m, gone: !same };
	});
	const settle = () => {
		const { pointer, focus } = at.current;
		if (!pointer && !focus) setStill(null);
		else setStill((s) => s ?? { max, rows: now });
	};
	const goneAt = rows.find((r) => r.gone && r.message.key === focused.current)
		?.message.key;
	// The focused button went with its message: its row takes the focus, so Tab goes to the next one.
	useLayoutEffect(() => {
		if (!goneAt || document.activeElement !== document.body) return;
		box.current
			?.querySelector<HTMLElement>(`[data-row="${CSS.escape(goneAt)}"]`)
			?.focus();
	}, [goneAt]);
	const shownKeys = new Set(shown.map((m) => m.key));
	return {
		rows,
		hidden: live.filter((m) => !shownKeys.has(m.key)),
		hold: {
			ref: box,
			onPointerEnter: (e: PointerEvent) => {
				if (e.pointerType === "touch") return;
				at.current.pointer = true;
				settle();
			},
			onPointerLeave: () => {
				at.current.pointer = false;
				settle();
			},
			onFocus: (e: FocusEvent) => {
				// A press leaves focus on its button; only the keyboard's own focus holds the list.
				at.current.focus = keyFocus(e.target);
				focused.current =
					(e.target as HTMLElement).closest<HTMLElement>("[data-row]")?.dataset
						.row ?? null;
				settle();
			},
			onBlur: (e: FocusEvent) => {
				if (box.current?.contains(e.relatedTarget as Node | null)) return;
				at.current.focus = false;
				focused.current = null;
				settle();
			},
		},
	};
}

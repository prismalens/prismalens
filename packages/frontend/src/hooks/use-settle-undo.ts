// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import type { SettledState, ThreadRow } from "@prismalens/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { settleKey } from "@/lib/api/hooks/use-threads-orpc";
import { tellSaveError } from "@/lib/save-errors";

export const UNDO_MS = 8000;

export interface SettleVars {
	id: string;
	settled: boolean;
	restore?: SettledState[];
}
interface SettleOpts {
	onSuccess?: (out: {
		ids: string[];
		previous: SettledState[];
		/** The server's end of the Undo window (#1024); absent before Surface F, which then uses UNDO_MS. */
		undoUntil?: string | null;
	}) => void;
	onError?: (err: unknown) => void;
}
export interface SettleCall {
	vars: SettleVars;
	opts: SettleOpts;
}
export interface UndoEntry {
	id: string;
	title: string;
	previous?: SettledState[];
	restoring?: boolean;
	/** Undo was pressed before Settle answered: it runs as soon as it can. */
	wanted?: boolean;
	/** The last Undo was refused; the line says so and Undo can be pressed again. */
	failed?: boolean;
	/** When Undo closes, from the server, never a timer started on arrival. */
	until?: number;
}
export interface SettleUndo {
	undo: UndoEntry | null;
	settle: (t: ThreadRow) => void;
	restore: () => void;
}

type Settled = Parameters<NonNullable<SettleOpts["onSuccess"]>>[0];
/** Answers each call by its own promise: `mutate` drops a call's callbacks when a second one starts. */
export const byPromise =
	(send: (vars: SettleVars) => Promise<Settled>) =>
	(vars: SettleVars, { onSuccess, onError }: SettleOpts) =>
		void send(vars).then(onSuccess, onError);

/** Only this refusal is safe to follow with a plain unsettle; any other may protect a newer change. */
const windowEnded = (e: unknown) =>
	e instanceof ORPCError &&
	e.code === "CONFLICT" &&
	(e.data as { reason?: string } | undefined)?.reason === "ended";

/**
 * Settle with one Undo line. The window opens once Settle returns the exact states to put
 * back, and those states are kept until a restore succeeds (#1020).
 */
export function useSettleUndo(
	mutate: (vars: SettleVars, opts: SettleOpts) => void,
): SettleUndo {
	const [undo, setUndo] = useState<UndoEntry | null>(null);
	// Each thread's newest Settle: only its answers, and its Undo's, change the line.
	const newest = useRef(new Map<string, symbol>());
	const ours = (id: string) => {
		const token = newest.current.get(id);
		const latest = () => newest.current.get(id) === token;
		const mine = (u: UndoEntry | null): u is UndoEntry =>
			u?.id === id && latest();
		return { latest, mine };
	};

	useEffect(() => {
		if (!undo?.previous || undo.restoring) return;
		const t = window.setTimeout(
			() => setUndo((u) => (u === undo ? null : u)),
			// A slow answer can use up the server's window; the person still gets time to press.
			undo.until ? Math.max(4_000, undo.until - Date.now()) : UNDO_MS,
		);
		return () => window.clearTimeout(t);
	}, [undo]);

	const settle = (t: ThreadRow) => {
		if (undo?.id === t.id) return;
		const id = t.id;
		newest.current.set(id, Symbol(id));
		const { mine } = ours(id);
		setUndo({ id, title: t.title?.trim() || "Thread" });
		mutate(
			{ id, settled: true },
			{
				onSuccess: ({ previous, undoUntil }) => {
					setUndo((u) =>
						mine(u)
							? {
									...u,
									previous,
									...(undoUntil ? { until: Date.parse(undoUntil) } : {}),
								}
							: u,
					);
				},
				onError: (e) => {
					setUndo((u) => (mine(u) && !u.previous ? null : u));
					void tellSaveError(e, settleKey({ id, settled: true }));
				},
			},
		);
	};

	const restore = () => {
		if (undo && !undo.previous) return setUndo({ ...undo, wanted: true });
		if (!undo?.previous || undo.restoring) return;
		const { id, previous } = undo;
		const { latest, mine } = ours(id);
		const done = () => setUndo((u) => (mine(u) ? null : u));
		// The line has room for the thread's name only, so the toast says why.
		const failed = (e: unknown) => {
			void tellSaveError(e, settleKey({ id, settled: false }));
			setUndo((u) =>
				mine(u) ? { ...u, restoring: false, wanted: false, failed: true } : u,
			);
		};
		setUndo({ ...undo, restoring: true, failed: false });
		mutate(
			{ id, settled: false, restore: previous },
			{
				onSuccess: done,
				onError: (e) => {
					if (!windowEnded(e)) return failed(e);
					// Settled again since: that newer choice stands.
					if (!latest()) return;
					// Past the server's window the exact state is gone; the thread still comes back.
					mutate({ id, settled: false }, { onSuccess: done, onError: failed });
				},
			},
		);
	};

	const early = !!undo?.wanted && !!undo.previous && !undo.restoring;
	const restoreEarly = useEffectEvent(restore);
	useEffect(() => {
		if (early) restoreEarly();
	}, [early]);

	return { undo, settle, restore };
}

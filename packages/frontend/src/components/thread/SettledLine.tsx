// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import type { SettledInfo } from "@prismalens/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Strip, StripAction } from "@/components/kit/Strip";
import type { SettledNow } from "@/components/shell/SettleDialog";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { useNow } from "@/hooks/use-now";
import { useSettleThread } from "@/lib/api/hooks/use-threads-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { settledEnds, settledWhy } from "@/lib/settled-words";

const reasonOf = (e: unknown) =>
	e instanceof ORPCError && e.code === "CONFLICT"
		? (e.data as { reason?: string } | undefined)?.reason
		: undefined;

/**
 * On the message box's top edge while the thread is settled: why, since when, and the way back.
 * The window that settled it offers Undo until the server's deadline, which keeps all it held.
 */
export function SettledLine({
	threadId,
	settled,
	undo,
	onReopened,
	onFocusLost,
}: {
	threadId: string;
	settled: SettledInfo;
	/** This window's own settle, while its Undo may still run. */
	undo?: SettledNow["undo"];
	/** The server took it back. */
	onReopened: () => void;
	/** The line went while focus was in it. */
	onFocusLost: () => void;
}) {
	const minute = useNow(30_000) ?? Date.now();
	const deadline = settled.undoUntil ? Date.parse(settled.undoUntil) : 0;
	const [, tick] = useState(0);
	useEffect(() => {
		const left = deadline - Date.now();
		if (left <= 0) return;
		const t = setTimeout(() => tick((n) => n + 1), left + 50);
		return () => clearTimeout(t);
	}, [deadline]);
	const now = Math.max(minute, Date.now());
	const canUndo = !!undo && Date.parse(undo.undoUntil) > now;
	const settle = useSettleThread();
	const [failed, setFailed] = useState<string | null>(null);
	const reopen = async () => {
		setFailed(null);
		const plain = () =>
			settle.mutateAsync({
				id: threadId,
				settled: false,
				onlyIf: settled.actionId,
			});
		try {
			if (canUndo)
				await settle
					.mutateAsync({
						id: threadId,
						settled: false,
						restore: undo.previous,
					})
					// Pressed in time but answered late: what it held is gone, the thread still comes back.
					.catch((e: unknown) => {
						if (reasonOf(e) !== "ended") throw e;
						return plain();
					});
			else await plain();
			// The person moved this row: the list applies it now, not after they leave it.
			userMovedThreads([threadId]);
			onReopened();
		} catch (e) {
			setFailed(
				reasonOf(e) === "changed"
					? "Settled again since. Try again."
					: `Not reopened: ${getErrorMessage(e)}`,
			);
		}
	};
	const box = useRef<HTMLDivElement>(null);
	const lost = useRef(onFocusLost);
	lost.current = onFocusLost;
	useLayoutEffect(() => {
		const el = box.current;
		return () => {
			if (el?.contains(document.activeElement)) lost.current();
		};
	}, []);
	const ends = settledEnds(settled, now);
	return (
		<div ref={box} className="contents">
			<Strip
				quiet
				head="Settled"
				testId="settled-line"
				detail={
					failed ? (
						<span role="alert" className="text-danger">
							{failed}
						</span>
					) : (
						<>
							{settledWhy(settled, now)}
							{ends && <span className="ml-1.5 inline-block">{ends}</span>}
						</>
					)
				}
				actions={
					<StripAction
						// Kept focusable while it runs, so focus stays until the line goes.
						aria-disabled={settle.isPending}
						onClick={() => !settle.isPending && void reopen()}
						className="relative after:absolute after:-inset-x-3 after:-inset-y-3 after:content-[''] aria-disabled:text-text-3"
						testId="settled-line-reopen"
					>
						{canUndo ? "Undo" : "Reopen"}
					</StripAction>
				}
			/>
		</div>
	);
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useHost } from "@/lib/host/session";
import { ORPCError } from "@orpc/client";
import type { SettledInfo } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Strip, StripAction } from "@/components/kit/Strip";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import type { SettledNow } from "@/components/shell/SettleDialog";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { useNow } from "@/hooks/use-now";
import { useSettleThread } from "@/lib/api/hooks/use-threads-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { settledEnds, settledWhy, settlerName } from "@/lib/settled-words";

/** Why, in words; a thread that settled it opens from its name while it exists. */
function Why({ settled, now }: { settled: SettledInfo; now: number }) {
	const words = settledWhy(settled, now);
	if (!settled.thread) return words;
	const name = settlerName(settled);
	// Cut here, so a long title never pushes the button off its row; a touch screen has no hint, so there it wraps.
	const shown = (
		<Text
			told
			overflow="truncate"
			className="align-bottom pointer-fine:inline-block pointer-fine:max-sm:max-w-28 pointer-fine:sm:max-w-80"
		>
			{name}
		</Text>
	);
	const [before, after] = words.split(name);
	return (
		<>
			{before}
			<Hint label={name}>
				{settled.thread.gone ? (
					<span>{shown}</span>
				) : (
					<Link
						to="/threads/$id"
						params={{ id: settled.thread.id }}
						className="text-text-1 hover:underline"
						data-testid="settled-line-thread"
					>
						{shown}
					</Link>
				)}
			</Hint>
			{after}
		</>
	);
}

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
	// Kept with the settle it was about, so a newer one starts clean and the button keeps focus.
	const host = useHost();
	const [failure, setFailure] = useState<{
		of: string | null;
		text: string;
	} | null>(null);
	const failed = failure?.of === settled.actionId ? failure.text : null;
	const reopen = async () => {
		setFailure(null);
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
			userMovedThreads(host, [threadId]);
			onReopened();
		} catch (e) {
			setFailure({
				of: settled.actionId,
				text:
					reasonOf(e) === "changed"
						? "Settled again since. Try again."
						: `Not reopened: ${getErrorMessage(e)}`,
			});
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
	const ends = settledEnds(settled);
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
							{/* The gap is on the first part, so the second starts flush when it wraps. */}
							<span className="mr-1.5">
								<Why settled={settled} now={now} />
							</span>
							{ends && <span className="inline-block">{ends}</span>}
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

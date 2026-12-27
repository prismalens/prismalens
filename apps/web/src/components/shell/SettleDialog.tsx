// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	SETTLE_UNDO_MS,
	type SettledState,
	type SettlePreview,
} from "@prismalens/wire";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Button } from "@/components/ui/button";
import { useSettleThread } from "@/lib/api/hooks/use-threads-orpc";
import { useHost } from "@/lib/host/session";
import {
	endsNothing,
	holdCount,
	holdWords,
	SETTLE_HOLDS,
	type SettleHold,
	settleEndsLine,
} from "@/lib/settle-holds";
import { settleConfirm } from "@/lib/settle-summary";

/** One line per hold the thread has, with its icon; a kept worktree says why. */
export function SettleHolds({ preview }: { preview: SettlePreview }) {
	const holds = (Object.keys(SETTLE_HOLDS) as SettleHold[]).filter(
		(h) => holdCount(preview, h) > 0,
	);
	const kept = preview.worktrees.filter((w) => w.action === "keep");
	if (!holds.length && !kept.length)
		return (
			<p className="text-meta text-text-3" data-testid="settle-holds-none">
				{settleEndsLine(preview)}
			</p>
		);
	return (
		<ul className="flex flex-col gap-1.5" data-testid="settle-holds">
			{holds.map((h) => {
				const { Icon } = SETTLE_HOLDS[h];
				return (
					<li
						key={h}
						className="flex items-center gap-2 text-body text-text-1"
						data-hold={h}
					>
						<span className="flex shrink-0 text-text-3">
							<Icon className="size-3.5" aria-hidden />
						</span>
						Ends {holdWords(h, holdCount(preview, h))}
					</li>
				);
			})}
			{kept.map((w) => (
				<li
					key={w.dir}
					className="flex items-center gap-2 text-body text-text-2"
					data-hold="worktree-kept"
				>
					<span className="flex shrink-0 text-text-3">
						<SETTLE_HOLDS.worktrees.Icon className="size-3.5" aria-hidden />
					</span>
					<span className="min-w-0 truncate">
						Keeps {w.dir.split(/[\\/]/).pop()}
						{w.reason ? `: ${w.reason}` : ""}
					</span>
				</li>
			))}
		</ul>
	);
}

export interface SettledNow {
	at: string;
	/** The server took it; before that the page only expects it to. */
	answered?: true;
	/** Settle's answer: what Undo sends back, and until when. */
	undo?: { previous: SettledState[]; undoUntil: string; ended: SettlePreview };
}

/**
 * Settle from a thread's menu (#1101 category 20): what it ends first, then Settle. With
 * nothing to end it settles at once, as a row does; the page's own line offers Undo.
 */
export function SettleDialog({
	thread,
	onClose,
	onSettled,
}: {
	thread: { id: string; title: string | null };
	onClose: () => void;
	/** At once, then with the server's own time and what Undo needs; undefined if it failed. */
	onSettled?: (now: SettledNow | undefined) => void;
}) {
	const { orpc } = useHost();
	const preview = useQuery({
		...orpc.threads.settlePreview.queryOptions({ input: { id: thread.id } }),
		// The open dialog holds what it showed; it is read once per Settle.
		refetchOnWindowFocus: false,
	});
	const settle = useSettleThread("The Settle dialog or its Undo toast");
	const running = preview.data?.running ?? 0;
	// The promise, not mutate's callbacks: those are dropped once the dialog unmounts (#1101 category 20).
	const confirm = () => {
		// The header reads Settled from the click, not the round trip (#1101 cat 20).
		onSettled?.({ at: new Date().toISOString() });
		return settle
			.mutateAsync({
				id: thread.id,
				settled: true,
				...(running ? { stopRunning: true } : {}),
			})
			.then(
				({ previous, undoUntil, ended }) => {
					// The server's own settle time, so a reload shows the same minute.
					onSettled?.({
						at: undoUntil
							? new Date(Date.parse(undoUntil) - SETTLE_UNDO_MS).toISOString()
							: new Date().toISOString(),
						answered: true,
						...(undoUntil && ended
							? { undo: { previous, undoUntil, ended } }
							: {}),
					});
					onClose();
				},
				(e: unknown) => {
					onSettled?.(undefined);
					throw e;
				},
			);
	};
	// Only a fresh preview may skip the confirm: a cached one can miss a watch armed since.
	const quiet =
		!!preview.data && !preview.isFetching && endsNothing(preview.data);
	const fired = useRef(false);
	useEffect(() => {
		if (!quiet || fired.current) return;
		fired.current = true;
		// The dialog opens on `settle.error` and offers it again.
		confirm().catch(() => {});
	});
	if (
		!settle.isError &&
		!preview.isError &&
		(quiet || !preview.data || preview.isFetching)
	)
		return null;
	return (
		<Confirm
			open
			onOpenChange={(o) => !o && onClose()}
			title={settleConfirm({ running }) ?? "Settle this thread?"}
			description={
				preview.data ? (
					<SettleHolds preview={preview.data} />
				) : (
					<Button
						variant="text"
						size="sm"
						disabled={preview.isFetching}
						onClick={() => void preview.refetch()}
					>
						Check again
					</Button>
				)
			}
			tone="plain"
			confirmLabel={running ? "Stop and settle" : "Settle"}
			onConfirm={confirm}
			isLoading={!preview.data}
			error={preview.error ?? settle.error}
			testId="settle-dialog"
		/>
	);
}

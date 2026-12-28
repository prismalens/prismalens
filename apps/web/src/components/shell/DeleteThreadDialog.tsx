// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Problem } from "@/components/shared/State";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import { useThreadBatch } from "@/lib/api/hooks/use-threads-orpc";
import { confirmed, failedWith, resolved } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { deleteLines, threadCount, whyNone } from "@/lib/thread-batch-words";

/** Delete from a thread's menu: what goes with it first, then Delete, then Undo on the toast. */
export function DeleteThreadDialog({
	thread,
	onClose,
	onDeleted,
}: {
	thread: { id: string; title: string | null };
	onClose: () => void;
	onDeleted?: () => void;
}) {
	const queryClient = useQueryClient();
	const { count, apply, undo } = useThreadBatch();
	const schedules = useSchedules({ fresh: true });
	const { mutate } = count;
	const asked = useRef(false);
	const ask = () => mutate({ action: "delete", ids: [thread.id] });
	useEffect(() => {
		if (asked.current) return;
		asked.current = true;
		mutate({ action: "delete", ids: [thread.id] });
	}, [mutate, thread.id]);
	// A cached list is not enough to warn by: wait for the read this dialog asked for.
	const read = schedules.isFetchedAfterMount;
	const unread = read && (schedules.isError || !schedules.data);
	const own =
		read && !unread
			? (schedules.data?.inThreads.filter((s) => s.threadId === thread.id) ??
				[])
			: [];
	const people = own.filter((s) => s.job.createdBy === "user").length;
	const ready = count.data && read ? count.data : null;
	const lines = ready
		? deleteLines(ready, { agents: own.length - people, people })
		: [];

	const offerUndo = (batchId: string, done: number, until: string | null) => {
		const key = `thread:delete:${thread.id}`;
		const what = `${threadCount(done)} deleted`;
		if (!until) return confirmed({ key, what });
		confirmed({
			key,
			what,
			// A slow answer can use up the server's window; a late press is told it ended.
			duration: Math.max(4_000, Date.parse(until) - Date.now()),
			action: {
				label: "Undo",
				testId: "thread-delete-undo",
				onClick: () => {
					userMovedThreads(queryClient, [thread.id]);
					undo.mutateAsync({ batchId }).then(
						() => resolved(key),
						(e: unknown) => failedWith(e, { key, what: "Not undone" }),
					);
				},
			},
		});
	};

	return (
		<Confirm
			open
			onOpenChange={(o) => !o && onClose()}
			title={`Delete ${thread.title || "this thread"}?`}
			description={
				<>
					Its messages and attachments are removed. You can undo for 8 seconds.
					{lines.length ? (
						<ul data-testid="delete-thread-lines">
							{lines.map((l) => (
								<li key={l}>{l}</li>
							))}
						</ul>
					) : null}
				</>
			}
			confirmLabel="Delete"
			onConfirm={async () => {
				if (!ready) return;
				userMovedThreads(queryClient, [thread.id]);
				const result = await apply.mutateAsync({ batchId: ready.batchId });
				if (!result.done) throw new Error(whyNone(result));
				offerUndo(result.batchId, result.done, result.undoUntil);
				onClose();
				onDeleted?.();
			}}
			isLoading={!ready}
			testId="delete-thread-dialog"
		>
			{count.error ? (
				<Problem text={getErrorMessage(count.error)} onRetry={ask} />
			) : null}
			{unread ? (
				<Problem
					text="Couldn't check its schedules."
					onRetry={() => void schedules.refetch()}
				/>
			) : null}
		</Confirm>
	);
}

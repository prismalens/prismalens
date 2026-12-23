// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { useThreadBatch } from "@/lib/api/hooks/use-threads-orpc";
import { deleteLines, whyNone } from "@/lib/thread-batch-words";
import { useBatchToast } from "./batch-toast";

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
	const { count, apply } = useThreadBatch();
	const batchToast = useBatchToast();
	const { mutate } = count;
	const asked = useRef(false);
	useEffect(() => {
		if (asked.current) return;
		asked.current = true;
		mutate({ action: "delete", ids: [thread.id] });
	}, [mutate, thread.id]);
	const counted = count.data;
	const lines = counted ? deleteLines(counted) : [];
	return (
		<Confirm
			open
			onOpenChange={(o) => !o && onClose()}
			title={`Delete ${thread.title || "this thread"}?`}
			description={
				<>
					Its messages and files are removed. You can undo for 8 seconds.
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
				if (!counted) return;
				const result = await apply.mutateAsync({ batchId: counted.batchId });
				if (!result.done) throw new Error(whyNone(result));
				batchToast([result]);
				onClose();
				onDeleted?.();
			}}
			isLoading={!counted}
			error={count.error}
			testId="delete-thread-dialog"
		/>
	);
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Confirm } from "@/components/shared/Confirm";
import { ScheduleForm } from "./ScheduleForm";
import type { Scheduled } from "./scheduled";
import { useScheduleActs } from "./use-schedule-acts";

/** Edit, Duplicate and Delete for a schedule of either kind, from its row and its page. */
export function ScheduleDialogs({
	s,
	act,
	onClose,
	onDeleted,
	onMoved,
}: {
	s: Scheduled;
	act: "edit" | "duplicate" | "delete";
	onClose: () => void;
	onDeleted?: () => unknown;
	onMoved?: (id: string) => void;
}) {
	const { remove } = useScheduleActs(s);
	const onOpenChange = (open: boolean) => {
		if (!open) onClose();
	};
	if (act === "delete")
		return (
			<Confirm
				open
				onOpenChange={onOpenChange}
				title={`Delete ${s.name}?`}
				description={
					s.of.kind === "thread"
						? s.thread
							? "The messages it sent stay in the thread. It sends no more."
							: "It sends no more."
						: "The threads it started stay. It starts no more."
				}
				confirmLabel="Delete"
				onConfirm={async () => {
					await remove();
					await onDeleted?.();
				}}
			/>
		);
	const { of } = s;
	return (
		<ScheduleForm
			open
			onOpenChange={onOpenChange}
			onMoved={onMoved}
			{...(of.kind === "thread"
				? { editingThread: of.schedule }
				: act === "edit"
					? { editing: of.schedule }
					: { copyOf: of.schedule })}
		/>
	);
}

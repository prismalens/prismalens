// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import { Confirm } from "@/components/shared/Confirm";
import { Skeleton } from "@/components/ui/skeleton";
import { useConnectionDeletionImpact } from "@/lib/api/hooks";
import { DeletionImpactSection } from "./DeletionImpactSection";

interface DeleteConnectionDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	connectionId: string | null;
	/** Closes the dialog when it resolves; a rejection shows inside it. */
	onDelete: () => Promise<unknown>;
}

export function DeleteConnectionDialog({
	open,
	onOpenChange,
	connectionId,
	onDelete,
}: DeleteConnectionDialogProps) {
	const { data: impact, isLoading } = useConnectionDeletionImpact(
		open ? connectionId : null,
	);

	return (
		<Confirm
			open={open}
			onOpenChange={onOpenChange}
			title="Delete connection?"
			description={<p>This removes the connection. The integration stays.</p>}
			confirmLabel="Delete"
			onConfirm={onDelete}
			isLoading={isLoading}
		>
			{isLoading ? (
				<div className="space-y-2 py-2">
					<Skeleton className="h-4 w-full" />
					<Skeleton className="h-4 w-3/4" />
				</div>
			) : impact ? (
				<DeletionImpactSection
					impact={impact}
					showConnections={false}
					emptyLine="Nothing else uses this connection."
				/>
			) : null}
		</Confirm>
	);
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadBatchAction } from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ToastAction } from "@/components/ui/toast";
import { useOperator } from "@/hooks/use-operator";
import { toast, useToast } from "@/hooks/use-toast";
import { useThreadBatch } from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { useRead } from "@/lib/api/read";
import { getErrorMessage } from "@/lib/get-error-message";
import { BATCH_DID, threadCount } from "@/lib/thread-batch-words";

interface AppliedBatch {
	batchId: string;
	action: ThreadBatchAction;
	done: number;
	undoUntil: string | null;
}

const did = (b: AppliedBatch) =>
	`${threadCount(b.done)} ${BATCH_DID[b.action]}`;

/** Says what these batches did, with one Undo for all of them until the first deadline. */
export function useBatchToast() {
	const { undo } = useThreadBatch();
	const { mutateAsync } = undo;
	return (batches: readonly AppliedBatch[], by = "") => {
		const said = batches.map(did).join(", ");
		const until = batches.flatMap((b) =>
			b.undoUntil ? [Date.parse(b.undoUntil)] : [],
		);
		const undoAll = async () => {
			const got = await Promise.allSettled(
				batches.map((b) => mutateAsync({ batchId: b.batchId })),
			);
			const failed = got.find((r) => r.status === "rejected");
			if (failed)
				toast({
					title: "Not undone",
					description: getErrorMessage(failed.reason),
					variant: "destructive",
				});
		};
		return toast({
			title: `${by}${said}`,
			...(until.length
				? {
						duration: Math.max(0, Math.min(...until) - Date.now()),
						action: (
							<ToastAction
								altText={`Undo: ${said}`}
								onClick={() => void undoAll()}
								data-testid="batch-undo"
							>
								Undo
							</ToastAction>
						),
					}
				: {}),
		});
	};
}

/** An agent's bulk change gets the person's Undo too, wherever they are in the app. */
export function AgentBatchToasts() {
	const signedIn = useOperator().via !== null;
	const undoable = useRead(
		"batches",
		useQuery({
			...orpc.threads.undoableBatches.queryOptions({ input: {} }),
			enabled: signedIn,
		}),
	);
	const batchToast = useBatchToast();
	const { toasts } = useToast();
	const shown = useRef(new Set<string>());
	const last = useRef<{ id: string; batches: AppliedBatch[] } | null>(null);
	useEffect(() => {
		if (undoable.status !== "ready") return;
		const fresh = undoable.data.batches.filter(
			(b) => !shown.current.has(b.batchId),
		);
		if (!fresh.length) return;
		for (const b of fresh) shown.current.add(b.batchId);
		// One toast shows at a time, so a new one takes over what the open one still offers.
		const open = toasts.some((t) => t.id === last.current?.id && t.open);
		const batches = [...((open && last.current?.batches) || []), ...fresh];
		const { id } = batchToast(batches, "An agent changed threads: ");
		last.current = { id, batches };
	});
	return null;
}

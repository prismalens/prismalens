// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadBatchAction } from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ToastAction } from "@/components/ui/toast";
import { useOperator } from "@/hooks/use-operator";
import { toast } from "@/hooks/use-toast";
import { useThreadBatch } from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { useRead } from "@/lib/api/read";
import { getErrorMessage } from "@/lib/get-error-message";
import { BATCH_DID, threadCount } from "@/lib/thread-batch-words";

/** Says what a batch did, with Undo until its deadline. */
export function useBatchToast() {
	const { undo } = useThreadBatch();
	const { mutateAsync } = undo;
	return (
		b: {
			batchId: string;
			action: ThreadBatchAction;
			done: number;
			undoUntil: string | null;
		},
		by = "",
	) =>
		toast({
			title: `${by}${threadCount(b.done)} ${BATCH_DID[b.action]}`,
			...(b.undoUntil
				? {
						duration: Math.max(0, Date.parse(b.undoUntil) - Date.now()),
						action: (
							<ToastAction
								altText={`Undo: ${threadCount(b.done)} ${BATCH_DID[b.action]}`}
								onClick={() =>
									void mutateAsync({ batchId: b.batchId }).catch((e: unknown) =>
										toast({
											title: "Not undone",
											description: getErrorMessage(e),
											variant: "destructive",
										}),
									)
								}
								data-testid="batch-undo"
							>
								Undo
							</ToastAction>
						),
					}
				: {}),
		});
}

/** After a Stop: the threads this one's agent started run on, so stopping them is offered. */
export function useAlsoStop(startedBy: string) {
	const { count, apply } = useThreadBatch();
	const batchToast = useBatchToast();
	const refused = (e: unknown) =>
		toast({
			title: "Not stopped",
			description: getErrorMessage(e),
			variant: "destructive",
		});
	return async () => {
		const c = await count
			.mutateAsync({ action: "stop", filter: { startedBy } })
			.catch(() => null);
		if (!c?.threads) return;
		// Pressing it closes the toast, so it runs once.
		const stopThem = () =>
			void apply
				.mutateAsync({ batchId: c.batchId })
				.then((r) => batchToast(r), refused);
		toast({
			title: `${threadCount(c.threads)} it started still ${c.threads === 1 ? "runs" : "run"}`,
			action: (
				<ToastAction
					altText={`Also stop ${threadCount(c.threads)}`}
					onClick={stopThem}
					data-testid="also-stop"
				>
					Also stop {c.threads}
				</ToastAction>
			),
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
	const shown = useRef(new Set<string>());
	useEffect(() => {
		if (undoable.status !== "ready") return;
		for (const b of undoable.data.batches) {
			if (shown.current.has(b.batchId)) continue;
			shown.current.add(b.batchId);
			batchToast(b, "An agent changed threads: ");
		}
	});
	return null;
}

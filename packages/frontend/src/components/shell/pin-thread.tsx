// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { runOnTarget } from "@/components/kit/registry";
import { Button } from "@/components/ui/button";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { toast } from "@/hooks/use-toast";
import { threadMenuMutations } from "@/lib/api/hooks/use-threads-orpc";
import { getErrorMessage } from "@/lib/get-error-message";

/** Pins or unpins, and says a refusal with a way to try again. Settles when the list is read again. */
export function pinThread(
	queryClient: QueryClient,
	{ id, pinnedAt }: Pick<ThreadRow, "id" | "pinnedAt">,
): Promise<unknown> {
	const on = !pinnedAt;
	// The reader moved this row: the list applies it now, not after they leave (#1247 D25).
	userMovedThreads([id]);
	return threadMenuMutations
		.pin(queryClient)
		.mutate({ id, on })
		.catch((e: unknown) => {
			const failed = toast({
				title: on ? "Not pinned" : "Still pinned",
				description: getErrorMessage(e),
				variant: "destructive",
				action: (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => {
							failed.dismiss();
							void runOnTarget("thread.pin", id, () =>
								pinThread(queryClient, { id, pinnedAt }),
							);
						}}
						data-testid="pin-again"
					>
						Try again
					</Button>
				),
			});
		});
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import type { QueryClient } from "@tanstack/react-query";
import { runOnTarget } from "@/components/kit/registry";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { threadMenuMutations } from "@/lib/api/hooks/use-threads-orpc";
import { failedWith, resolved } from "@/lib/feedback";

/** Pins or unpins, and says a refusal with a way to try again. Settles when the list is read again. */
export function pinThread(
	queryClient: QueryClient,
	{ id, pinnedAt }: Pick<ThreadRow, "id" | "pinnedAt">,
): Promise<unknown> {
	const on = !pinnedAt;
	const key = `pin:${id}`;
	// The reader moved this row: the list applies it now, not after they leave (#1247 D25).
	userMovedThreads(queryClient, [id]);
	return threadMenuMutations
		.pin(queryClient)
		.mutate({ id, on })
		.then(() => resolved(key))
		.catch((e: unknown) => {
			failedWith(e, {
				key,
				what: on ? "Not pinned" : "Still pinned",
				action: {
					label: "Try again",
					testId: "pin-again",
					onClick: () =>
						void runOnTarget("thread.pin", id, () =>
							pinThread(queryClient, { id, pinnedAt }),
						),
				},
			});
		});
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAction, PendingAsk } from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { useComposerClient } from "@/lib/api/hooks/use-references-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { isRequest, withRequest } from "@/lib/ask-action";

/**
 * What an ask would do, with its pull request's title and branches from the thread's own list
 * where the ask was shown before the git host had said them.
 */
export function useKnownAction(
	ask: PendingAsk | undefined,
): AskAction | undefined {
	const action = ask?.permission?.action;
	const lacks = !!action && isRequest(action) && !(action.title && action.base);
	const { data } = useQuery(
		{
			...orpc.threads.pullRequests.queryOptions({
				input: { id: ask?.threadId ?? "" },
			}),
			enabled: lacks,
		},
		useComposerClient(),
	);
	return lacks ? withRequest(action, data?.pullRequests) : action;
}

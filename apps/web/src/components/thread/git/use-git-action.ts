// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitCommand, GitResult } from "@prismalens/wire";
import { QueryClientContext } from "@tanstack/react-query";
import { useContext } from "react";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";

export function useGitAction() {
	const { orpc } = useHost();
	const client = useContext(QueryClientContext);
	return async (request: {
		id: string;
		repository?: string;
		command: GitCommand;
	}): Promise<GitResult> => {
		const result = await ownError(
			"The line that shows the result",
			orpc.threads.gitAction.call(request),
		).catch((e: unknown) => ({ error: true, message: getErrorMessage(e) }));
		void client?.invalidateQueries({
			predicate: (q) => JSON.stringify(q.queryKey).includes(request.id),
		});
		return result;
	};
}

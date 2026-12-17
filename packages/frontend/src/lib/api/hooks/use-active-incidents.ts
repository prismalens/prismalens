// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	IncidentQuery,
	IncidentWithRelations,
} from "@prismalens/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useLiveRefreshInterval } from "@/lib/api/live-refresh";
import { client, orpc } from "@/lib/api/orpc-client";

type ListInput = Partial<IncidentQuery>;

/** One list query, every page: the API caps a page at 100 rows, not the list. */
function allPages(input: ListInput) {
	return {
		...orpc.incidents.list.queryOptions({ input }),
		queryFn: async ({ signal }: { signal?: AbortSignal }) => {
			const first = await client.incidents.list(input, { signal });
			const data = [...first.data];
			let page = first;
			while (page.pagination.hasMore) {
				page = await client.incidents.list(
					{ ...input, offset: data.length },
					{ signal },
				);
				if (page.data.length === 0) break;
				data.push(...page.data);
			}
			return { ...first, data };
		},
	};
}

export function useActiveIncidents(enabled = true) {
	const interval = useLiveRefreshInterval();
	const open = useQuery({
		...allPages({ open: true, limit: 100 }),
		refetchInterval: interval,
		enabled,
	});
	const cleared = useQuery({
		...allPages({ status: "resolved", limit: 100 }),
		refetchInterval: interval,
		enabled,
	});
	return useMemo<IncidentWithRelations[]>(
		() => [...(open.data?.data ?? []), ...(cleared.data?.data ?? [])],
		[open.data, cleared.data],
	);
}

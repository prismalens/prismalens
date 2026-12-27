// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageLimits, UsageQuery } from "@prismalens/wire";
import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentFacts } from "@/lib/agent-facts";
import { useHost } from "@/lib/host/session";

/** Tokens and cost from the turns agents reported, for one range and scope. */
export function useUsageSummary(query: UsageQuery) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.usage.summary.queryOptions({ input: query }),
		placeholderData: keepPreviousData,
		staleTime: 30_000,
	});
}

/** Each agent's usage windows as it last reported them. */
export function useUsageLimits(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.usage.limits.queryOptions({ input: {} }),
		enabled,
		staleTime: 30_000,
	});
}

/** A panel that opens reads an agent's limits again once its newest read is this old (#1180). */
export const LIMIT_READ_AFTER_MS = 5 * 60 * 1000;

/** One agent's limit read, asked for or not: another agent's never ends its failure. */
const limitsKey = (v: unknown) => `limits:${(v as { agent: string }).agent}`;

/**
 * On open, one limit read per agent that has one before a run and whose newest read, kept
 * or failed, is absent or older than five minutes; never twice in one mount. `refresh` reads
 * one agent now, whatever its age; `reading` lists the agents with a read in flight.
 */
export function useLimitReadsOnOpen(
	limits: UsageLimits | undefined,
	now: () => number = Date.now,
) {
	const { orpc } = useHost();
	const client = useQueryClient();
	const [reading, setReading] = useState<readonly string[]>([]);
	// Per-call callbacks fire only for the latest mutate; this one runs for every read.
	const onSettled = (
		_d: unknown,
		_e: unknown,
		{ agent }: { agent: string },
	) => {
		setReading((r) => r.filter((a) => a !== agent));
		return client.invalidateQueries({ queryKey: orpc.usage.limits.key() });
	};
	const { mutate: readQuietly } = useMutation({
		...orpc.usage.readLimits.mutationOptions({
			meta: {
				ownError: "Quiet: nobody asked, and the last read's time stays",
				saves: limitsKey,
			},
		}),
		onSettled,
	});
	const { mutate: readAsked } = useMutation({
		...orpc.usage.readLimits.mutationOptions({ meta: { saves: limitsKey } }),
		onSettled,
	});
	const start = useCallback(
		(agent: string, read: (v: { agent: string }) => void) => {
			setReading((r) => (r.includes(agent) ? r : [...r, agent]));
			read({ agent });
		},
		[],
	);
	const refresh = useCallback(
		(agent: string) => start(agent, readAsked),
		[start, readAsked],
	);
	const asked = useRef(new Set<string>());
	useEffect(() => {
		for (const a of limits?.agents ?? []) {
			if (asked.current.has(a.agent)) continue;
			if (!agentFacts(a.agent)?.limitsBeforeRun) continue;
			const newest = Math.max(
				a.checkedAt ? Date.parse(a.checkedAt) : 0,
				a.triedAt ? Date.parse(a.triedAt) : 0,
			);
			if (newest && now() - newest < LIMIT_READ_AFTER_MS) continue;
			asked.current.add(a.agent);
			start(a.agent, readQuietly);
		}
	}, [limits, start, readQuietly, now]);
	return { refresh, reading };
}

/** The person's API prices for models their agents report no cost for (#1180). */
export function useUsagePrices() {
	const { orpc } = useHost();
	return useQuery(orpc.usage.prices.queryOptions({ input: {} }));
}

export function useSetUsagePrices() {
	const { orpc } = useHost();
	const client = useQueryClient();
	return useMutation({
		...orpc.usage.setPrices.mutationOptions({
			meta: { ownError: "The line under the prices" },
		}),
		onSuccess: (data) => {
			client.setQueryData(orpc.usage.prices.queryKey({ input: {} }), data);
			client.invalidateQueries({ queryKey: orpc.usage.summary.key() });
		},
	});
}

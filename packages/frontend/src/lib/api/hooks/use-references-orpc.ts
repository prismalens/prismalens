// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReferenceSearchInput } from "@prismalens/contracts";
import {
	QueryClient,
	QueryClientContext,
	useMutation,
	useQuery,
} from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { saveErrors } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

let fallback: QueryClient | null = null;

/**
 * The page's query client, or the composer's own where a page renders the box without
 * one (a dialog in a test harness); the box never needs its host to provide it.
 */
export function useComposerClient(): QueryClient {
	const client = useContext(QueryClientContext);
	if (client) return client;
	fallback ??= new QueryClient({ mutationCache: saveErrors() });
	return fallback;
}

/** Typing settles this long before the search runs. */
export const SEARCH_DEBOUNCE_MS = 120;

function useDebounced<T>(value: T, ms: number): T {
	const [v, setV] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setV(value), ms);
		return () => clearTimeout(t);
	}, [value, ms]);
	return v;
}

/** The `/`, `@` and `#` menu's one search (#1024); off while no trigger is open. */
export function useReferenceSearch(
	input: Partial<ReferenceSearchInput> | null,
	client?: QueryClient,
) {
	const settled = useDebounced(input, SEARCH_DEBOUNCE_MS);
	return useQuery(
		{
			...orpc.references.search.queryOptions({
				input: (settled ?? { q: "" }) as ReferenceSearchInput,
			}),
			enabled: !!settled && !!input,
			staleTime: 10_000,
			// Keep the last rows while the same trigger narrows, never another trigger's.
			placeholderData: (prev, last) =>
				(last?.queryKey[1] as { input?: { trigger?: string } } | undefined)
					?.input?.trigger === settled?.trigger
					? prev
					: undefined,
		},
		client,
	);
}

/** A picked hit ranks higher next time. */
export function useReferenceUse(client?: QueryClient) {
	return useMutation(
		orpc.references.use.mutationOptions({
			meta: {
				ownError: "Quiet: it only ranks a picked reference higher next time",
			},
		}),
		client,
	);
}

/** Pasted links a connected source recognises, as hits (#1024). */
export function useResolveLinks(client?: QueryClient) {
	return useMutation(
		orpc.references.resolve.mutationOptions({
			meta: { ownError: "The pasted link stays a link" },
		}),
		client,
	);
}

/** The one status of each thread the menu lists (#1101 category 6), on the box's own client. */
export function useHitStatuses(ids: readonly string[], client?: QueryClient) {
	const sorted = Array.from(new Set(ids)).sort();
	return useQuery(
		{
			...orpc.threads.statuses.queryOptions({ input: { ids: sorted } }),
			enabled: sorted.length > 0,
			staleTime: 10_000,
			placeholderData: (prev) => prev,
		},
		client,
	);
}

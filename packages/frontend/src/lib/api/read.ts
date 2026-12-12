// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";

/**
 * What a read knows (KIT1 class A): a cached empty list with a failed refetch
 * is `ready` with `refetch: "failed"`, never a true empty. Render it through
 * `<Read>` (kit/Read.tsx); `data` is reachable only after narrowing to ready.
 */
export type Read<T> =
	| { status: "disabled" }
	| { status: "loading"; failed: readonly string[]; retry: () => void }
	| { status: "failed"; failed: readonly string[]; retry: () => void }
	| {
			status: "ready";
			data: T;
			empty: boolean;
			refetch: "ok" | "failed";
			failed: readonly string[];
			retry: () => void;
	  };

export type DataOf<R> = R extends { status: "ready"; data: infer T }
	? T
	: never;

/** Wraps one query; `name` is what `failed` reports. */
export function useRead<T>(
	name: string,
	query: UseQueryResult<T>,
	isEmpty?: (data: T) => boolean,
): Read<T> {
	const { status, fetchStatus, data, refetch, errorUpdateCount } = query;
	return useMemo((): Read<T> => {
		const retry = () => void refetch();
		// A data-less query goes back to pending while it refetches; it stays failed until it answers.
		if (data === undefined && errorUpdateCount > 0)
			return { status: "failed", failed: [name], retry };
		if (status === "pending")
			return fetchStatus === "idle"
				? { status: "disabled" }
				: { status: "loading", failed: [], retry };
		if (data === undefined) return { status: "failed", failed: [name], retry };
		const failedRefetch = status === "error";
		return {
			status: "ready",
			data,
			empty: isEmpty?.(data) ?? false,
			refetch: failedRefetch ? "failed" : "ok",
			failed: failedRefetch ? [name] : [],
			retry,
		};
	}, [name, status, fetchStatus, data, refetch, errorUpdateCount, isEmpty]);
}

type AllData<R extends Record<string, Read<unknown>>> = {
	[K in keyof R]: DataOf<R[K]>;
};

/** Ready only when every read answered; failed names each failed read and retries only those. */
export function all<R extends Record<string, Read<unknown>>>(
	reads: R,
	isEmpty?: (data: AllData<R>) => boolean,
): Read<AllData<R>> {
	const entries = Object.entries(reads);
	const failing = entries.filter(
		([, r]) => r.status !== "disabled" && r.failed.length > 0,
	);
	const retry = () => {
		for (const [, r] of failing) if (r.status !== "disabled") r.retry();
	};
	const failed = failing.map(([name]) => name);
	if (entries.some(([, r]) => r.status === "failed"))
		return { status: "failed", failed, retry };
	if (entries.some(([, r]) => r.status === "loading"))
		// A cached read whose refetch failed still says so while another read loads.
		return { status: "loading", failed, retry };
	if (entries.some(([, r]) => r.status === "disabled"))
		return { status: "disabled" };
	const data = Object.fromEntries(
		entries.map(([name, r]) => [
			name,
			r.status === "ready" ? r.data : undefined,
		]),
	) as AllData<R>;
	return {
		status: "ready",
		data,
		empty: isEmpty
			? isEmpty(data)
			: entries.every(([, r]) => r.status === "ready" && r.empty),
		refetch: failed.length > 0 ? "failed" : "ok",
		failed,
		retry,
	};
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import type { AlertQuery } from "@prismalens/contracts";
/**
 * Alert hooks using oRPC client
 *
 * Type-safe hooks for alert operations using oRPC with TanStack Query.
 */
import { useQuery } from "@tanstack/react-query";
import { useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";

/**
 * Fetch list of alerts with optional filters
 */
export function useAlerts(params?: Partial<AlertQuery>) {
	return useQuery(
		orpc.alerts.list.queryOptions({
			input: params ?? {},
		}),
	);
}

/**
 * Fetch alert statistics
 */
export function useAlertStats(enabled = true) {
	return useQuery({
		...orpc.alerts.getStats.queryOptions({ input: {} }),
		enabled,
		refetchInterval: useLiveRefreshInterval(),
	});
}

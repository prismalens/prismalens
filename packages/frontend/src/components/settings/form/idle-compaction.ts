// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	HARNESS_REGISTRY,
	type HarnessDescriptor,
} from "@prismalens/config/harness";

/** Idle compaction only does something once an agent states how long its cache lives (#1024). */
export function idleCompactionApplies(
	registry: Record<
		string,
		Pick<HarnessDescriptor, "cacheTtlMinutes" | "compactsWhenIdle">
	> = HARNESS_REGISTRY,
): boolean {
	return Object.values(registry).some(
		(h) => h.cacheTtlMinutes !== null && !h.compactsWhenIdle,
	);
}

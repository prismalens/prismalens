// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	MODEL_USES,
	type ModelUse,
	type UseDefault,
	UseDefaultSchema,
} from "@prismalens/contracts/schemas";

/** Per-use defaults that still name a known agent; `null` or junk drops the use. */
export function cleanUseDefaults(
	raw: unknown,
): Partial<Record<ModelUse, UseDefault>> {
	if (!raw || typeof raw !== "object") return {};
	const out: Partial<Record<ModelUse, UseDefault>> = {};
	for (const use of MODEL_USES) {
		const parsed = UseDefaultSchema.safeParse(
			(raw as Record<string, unknown>)[use],
		);
		if (parsed.success) out[use] = parsed.data;
	}
	return out;
}

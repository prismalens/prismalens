// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

/**
 * Dispatch configuration — the one knob of the in-process dispatch loop that
 * claims investigation jobs from the JobStore (0005 §2: one process, no
 * worker, no reclaim).
 *
 * Fairness here is a GLOBAL CONCURRENCY CAP and nothing else: there is no fairness
 * key, no weighted round-robin, and no per-key policy in the claim query.
 */
export const dispatchSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		PRISMALENS_DISPATCH_CONCURRENCY: z.coerce
			.number()
			.int()
			.min(1, "Concurrency must be at least 1")
			.max(100, "Concurrency must not exceed 100")
			.optional()
			.describe(
				"Runs at once; when set it wins over Settings → Agents → Runs at once (#1334 L10)",
			),
	}),
);

export type DispatchConfig = z.infer<typeof dispatchSchema>;

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lazySchema } from "@prismalens/wire/config/lazy-schema";
import { z } from "zod";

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

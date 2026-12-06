// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

export const dispatchSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		PRISMALENS_DISPATCH_CONCURRENCY: z.coerce
			.number()
			.int()
			.min(1, "Concurrency must be at least 1")
			.max(100, "Concurrency must not exceed 100")
			.default(3)
			.describe("Global cap on concurrently running investigation jobs"),
	}),
);

export type DispatchConfig = z.infer<typeof dispatchSchema>;

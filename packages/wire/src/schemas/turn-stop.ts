// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Stop names one prompt group, not a job or a thread. Host scope comes from the connection; the
 * claim token and enqueue generation behind it never leave the host.
 */

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";

/** One per cancellable prompt group, kept on retry and recovery, replaced at the next prompt. */
export const RootRequestIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().min(1).max(200),
);

/** A paired backend. Caches, stream cursors and commands are keyed by it. */
export const HostIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().min(1).max(200),
);

/** `rootRequestId` absent means whatever runs when the host reads the request. */
export const StopRequestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ rootRequestId: RootRequestIdSchema.optional() }),
);
export type StopRequest = z.infer<typeof StopRequestSchema>;

/** `requested` is not stopped; `superseded` means a newer root runs and nothing was touched. */
export const StopDispositionSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["requested", "settled", "superseded", "not_running"]),
);
export type StopDisposition = z.infer<typeof StopDispositionSchema>;

export const StopAckSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		rootRequestId: RootRequestIdSchema.nullable(),
		disposition: StopDispositionSchema,
		/** A repeat returns the first request's time. */
		firstRequestedAt: DateStringSchema.nullable(),
	}),
);
export type StopAck = z.infer<typeof StopAckSchema>;

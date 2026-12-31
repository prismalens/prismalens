// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { oc } from "./access.js";

export const OperatorViaEnum = /* @__PURE__ */ lazySchema(() =>
	z.enum(["device"]),
);
export type OperatorVia = z.infer<typeof OperatorViaEnum>;

const WhoamiSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Why the caller counts as the operator, or null when they do not. */
		via: OperatorViaEnum.nullable(),
		/** What the caller may do; `admin:access` manages pairing. Empty when `via` is null. */
		scopes: z.array(z.string()),
		/** When via is null, why authentication failed if known (e.g. "revoked"). */
		reason: z.enum(["revoked"]).optional(),
		/** Whether this request carried its device's key; absent when `via` is null. */
		deviceKey: z.enum(["held", "missing"]).optional(),
	}),
);
export type Whoami = z.infer<typeof WhoamiSchema>;

export const operatorContract = {
	/**
	 * GET /operator/whoami
	 */
	whoami: oc
		.route({
			method: "GET",
			path: "/operator/whoami",
			summary: "Whether the caller is this instance's operator, and why",
			tags: ["operator"],
		})
		.input(z.object({}))
		.output(WhoamiSchema),
};

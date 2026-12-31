// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * An isolated agent instance's id (#1398): a cuid the API minted. Absent or null on a run,
 * schedule or check means the harness's external login, never "the current default".
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

export const AgentInstanceIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.string().regex(/^c[a-z0-9]{20,31}$/, "Not an agent instance id"),
);

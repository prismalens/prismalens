// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_IDS } from "@prismalens/config/harness";
import type {
	UsageLimits,
	UsageQuery,
	UsageSummary,
} from "@prismalens/contracts";
import {
	defineHarnessTool,
	type HarnessTool,
	registered,
} from "@prismalens/integrations/harness";
import { z } from "zod";
import { ANYWHERE } from "./serves.js";

/** The usage module's UsageService, reached at call time like the cron jobs. */
export const USAGE_READ = Symbol("USAGE_READ");

export interface UsageData {
	limits(): Promise<UsageLimits>;
	summary(query: UsageQuery): Promise<UsageSummary>;
}

/** Read-only usage and plan limits (#1334 L10): what is recorded, never a fresh account check. */
export function usageTools(data: UsageData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_usage_read"),
			group: "knowledge",
			serves: ANYWHERE,
			input: z.object({
				agent: z.enum(HARNESS_IDS).optional(),
				range: z.enum(["24h", "7d", "30d"]).optional(),
			}),
			run: async ({ agent, range = "24h" }) => {
				const [limits, summary] = await Promise.all([
					data.limits(),
					data.summary({ range, ...(agent ? { agent } : {}) }),
				]);
				return {
					value: {
						range,
						agents: limits.agents.filter((a) => !agent || a.agent === agent),
						totals: summary.totals,
						threads: summary.threads,
						models: summary.models,
					},
				};
			},
		}),
	];
}

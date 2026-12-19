// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	defineHarnessTool,
	fail,
	type HarnessTool,
	registered,
} from "@prismalens/integrations/harness";
import { z } from "zod";
import { INCIDENT_ONLY } from "./serves.js";

export interface SimilarIncident {
	number: number;
	title: string;
	service: string | null;
	status: string;
	resolvedAt: string | null;
	/** What the operator recorded as the real cause on close. */
	actualCause: { cause: string; category: string | null } | null;
	/** 0 to 100, as the similarity table stores it. */
	similarityScore: number;
	matchedOn: string[];
}

/** What PrismaLens remembers of other incidents; null when the run has nothing to read. */
export interface HistoryData {
	similar(
		runId: string,
		limit: number,
	): Promise<{ incident: number; similar: SimilarIncident[] } | null>;
}

const noIncident = () =>
	fail(
		"not_found",
		"This run has no incident recorded.",
		"Continue from the alerts in your prompt.",
	);

export function historyTools(data: HistoryData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_incidents_similar"),
			group: "knowledge",
			serves: INCIDENT_ONLY,
			input: z.object({
				limit: z.number().int().min(1).max(20).default(5),
			}),
			run: async ({ limit }, ctx) => {
				const r = await data.similar(ctx.runId, limit);
				return r ? { value: r } : noIncident();
			},
		}),
	];
}

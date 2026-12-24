// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import type { HarnessStatus } from "@prismalens/contracts";

export function ratingNotice(agent?: HarnessStatus) {
	const rating = agent?.readiness?.rating;
	if (!agent || !rating || rating.rating === "supported") return null;
	const adapter = HARNESS_REGISTRY[agent.id as HarnessId]?.managed?.adapter;
	const name = adapter && rating.component === adapter ? adapter : agent.label;
	const broken = rating.rating === "broken";
	const state = broken ? "doesn't work with" : "has limited support in";
	const note = rating.note?.trim().replace(/\.$/, "");
	return {
		broken,
		fixed: rating.fixed === true,
		text: `${name} ${rating.version} ${state} PrismaLens${note ? `: ${note}` : ""}.`,
	};
}

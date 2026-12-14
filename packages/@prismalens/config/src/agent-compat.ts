// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { satisfies, validRange } from "semver";
import { z } from "zod";
import bundled from "./agent-compat.json" with { type: "json" };
import { type ComponentId, managedComponents } from "./providers/harness.js";

const component = z.custom<ComponentId>(
	(key) => typeof key === "string" && Object.hasOwn(managedComponents, key),
);
const range = z
	.string()
	.min(1)
	.refine((value) => validRange(value) !== null);
const rule = z.strictObject({
	range,
	rating: z.enum(["supported", "graceful", "broken"]),
	os: z.array(z.enum(["win32", "darwin", "linux"])).optional(),
	note: z.string(),
	by: z.string(),
	requires: z.partialRecord(component, range).optional(),
});
const withdrawal = z.strictObject({
	version: z.string(),
	reason: z.string(),
	use: z.string().optional(),
	by: z.string(),
});
export const AgentCompatSchema = z.strictObject({
	schema: z.literal(1),
	components: z.partialRecord(
		component,
		z.strictObject({ ranges: z.array(rule), withdrawn: z.array(withdrawal) }),
	),
});
export type AgentCompat = z.infer<typeof AgentCompatSchema>;
export const bundledAgentCompat = AgentCompatSchema.parse(bundled);
export type AgentRating = Pick<z.infer<typeof rule>, "rating" | "requires"> & {
	note?: string;
	use?: string;
};

export function rate(
	compat: AgentCompat,
	id: ComponentId,
	version: string,
	os: NodeJS.Platform,
): AgentRating {
	const entry = compat.components[id];
	const withdrawn = entry?.withdrawn.find((item) => item.version === version);
	if (withdrawn)
		return {
			rating: "broken",
			note: withdrawn.reason,
			...(withdrawn.use ? { use: withdrawn.use } : {}),
		};
	const match = entry?.ranges
		.slice()
		.reverse()
		.find(
			(item) =>
				(!item.os || item.os.some((platform) => platform === os)) &&
				satisfies(version, item.range),
		);
	if (!match) return { rating: "supported" };
	return {
		rating: match.rating,
		note: match.note,
		...(match.requires ? { requires: match.requires } : {}),
	};
}

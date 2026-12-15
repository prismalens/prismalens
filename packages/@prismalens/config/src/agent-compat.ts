// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { satisfies, valid, validRange } from "semver";
import { z } from "zod";
import bundled from "./agent-compat.json" with { type: "json" };
import { type ComponentId, managedComponents } from "./providers/harness.js";

const component = z.custom<ComponentId>(
	(key) => typeof key === "string" && Object.hasOwn(managedComponents, key),
);
// Keep published calendar dates intact outside semver comparisons.
export function comparableAgentVersion(id: string, text: string): string {
	if (managedComponents[id as ComponentId]?.versionFormat !== "calendar")
		return text;
	return text.replace(
		/(^|[\s|<>=~^])(\d{4})\.(\d{2})\.(\d{2})(?=$|[\s|])/g,
		(_, prefix, year, month, day) =>
			prefix + year + "." + Number(month) + "." + Number(day),
	);
}

export function validAgentVersion(
	id: string,
	version: unknown,
): version is string {
	if (typeof version !== "string") return false;
	const normalized = comparableAgentVersion(id, version);
	return valid(normalized) === normalized;
}

const range = z.string().min(1);
const rule = z.strictObject({
	range,
	rating: z.enum(["supported", "graceful", "broken"]),
	os: z.array(z.enum(["win32", "darwin", "linux"])).optional(),
	note: z.string(),
	by: z.string(),
	requires: z
		.partialRecord(component, range)
		.refine((entries) =>
			Object.entries(entries).every(
				([id, constraint]) =>
					validRange(comparableAgentVersion(id, constraint)) !== null,
			),
		)
		.optional(),
});
const withdrawal = z.strictObject({
	version: z.string(),
	reason: z.string(),
	use: z.string().optional(),
	by: z.string(),
});
export const AgentCompatSchema = z.strictObject({
	schema: z.literal(1),
	components: z
		.partialRecord(
			component,
			z.strictObject({ ranges: z.array(rule), withdrawn: z.array(withdrawal) }),
		)
		.refine((entries) =>
			Object.entries(entries).every(([id, entry]) =>
				entry.ranges.every(
					({ range }) => validRange(comparableAgentVersion(id, range)) !== null,
				),
			),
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
				satisfies(
					comparableAgentVersion(id, version),
					comparableAgentVersion(id, item.range),
				),
		);
	if (!match) return { rating: "supported" };
	return {
		rating: match.rating,
		note: match.note,
		...(match.requires ? { requires: match.requires } : {}),
	};
}

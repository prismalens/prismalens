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
		/(^|[\s|<>=~^])(\d{4})\.(\d{2})\.(\d{2})(?=$|[\s|-])/g,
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

function release(id: string, version: string) {
	return managedComponents[id as ComponentId]?.versionFormat === "calendar"
		? version.replace(/^(\d{4}\.\d{2}\.\d{2})-[a-f0-9]+$/, "$1")
		: version;
}

function matches(id: string, version: string, constraint: string) {
	const date = release(id, version);
	// A date-only alternative covers all builds that day. A build constraint keeps the hash.
	return constraint
		.split("||")
		.some((range) =>
			satisfies(
				comparableAgentVersion(
					id,
					/\d{4}\.\d+\.\d+-/.test(range) ? version : date,
				),
				comparableAgentVersion(id, range),
				{ includePrerelease: true },
			),
		);
}

// The writer stays strict. Older apps can still apply known rules from a newer writer.
const publishedEntry = z.object({
	ranges: z.array(z.object(rule.shape).nullable().catch(null)),
	withdrawn: z.array(z.object(withdrawal.shape).nullable().catch(null)),
});
export function readAgentCompat(value: unknown): AgentCompat {
	const { components } = z
		.object({
			schema: z.literal(1),
			components: z.record(z.string(), z.unknown()),
		})
		.parse(value);
	const result: AgentCompat = { schema: 1, components: {} };
	for (const [name, raw] of Object.entries(components)) {
		const id = component.safeParse(name);
		const entry = publishedEntry.safeParse(raw);
		if (id.success && entry.success)
			result.components[id.data] = {
				ranges: entry.data.ranges
					.filter((item) => item !== null)
					.filter(
						(item) =>
							validRange(comparableAgentVersion(name, item.range)) !== null,
					),
				withdrawn: entry.data.withdrawn.filter((item) => item !== null),
			};
	}
	return result;
}
export const bundledAgentCompat = AgentCompatSchema.parse(bundled);
export type AgentRating = Pick<z.infer<typeof rule>, "rating" | "requires"> & {
	note?: string;
	use?: string;
	/** The row's own refusal: "Run anyway" is not offered for it. */
	fixed?: true;
};

export function ratePair(
	compat: AgentCompat,
	versions: Partial<Record<ComponentId, string | null>>,
	os: NodeJS.Platform,
) {
	let limited:
		| (AgentRating & { component: ComponentId; version: string })
		| undefined;
	for (const component of Object.keys(versions) as ComponentId[]) {
		const version = versions[component];
		if (!version) continue;
		const { requires, ...result } = rate(compat, component, version, os);
		const verdict = { ...result, component, version };
		if (result.rating === "broken") return verdict;
		for (const [other, range] of Object.entries(requires ?? {})) {
			const installed = versions[other as ComponentId];
			if (!installed || !matches(other, installed, range))
				return {
					component,
					version,
					rating: "broken" as const,
					note: `requires ${other} ${range}`,
				};
		}
		if (result.rating === "graceful") limited ??= verdict;
	}
	return limited ?? { rating: "supported" as const };
}

export function rate(
	compat: AgentCompat,
	id: ComponentId,
	version: string,
	os: NodeJS.Platform,
): AgentRating {
	const unsupported = managedComponents[id]?.unsupported;
	if (unsupported && matches(id, version, unsupported.range))
		return { rating: "broken", note: unsupported.note, fixed: true };
	const entry = compat.components[id];
	const withdrawn = entry?.withdrawn.find(
		(item) => item.version === version || item.version === release(id, version),
	);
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
				matches(id, version, item.range),
		);
	if (!match) return { rating: "supported" };
	return {
		rating: match.rating,
		note: match.note,
		...(match.requires ? { requires: match.requires } : {}),
	};
}

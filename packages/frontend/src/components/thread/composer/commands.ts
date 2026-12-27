// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ReferenceHit,
	ReferenceSearchResult,
} from "@prismalens/contracts";
import type { ActiveTrigger } from "./trigger";

/** A page's own `/` action, such as Repeat, offered beside the search's commands. */
export interface LocalCommand {
	id: string;
	label: string;
	detail?: string;
}

/** A menu secondary is five words or fewer and never repeats the name (sheet §0.3). */
export function shortDetail(c: LocalCommand): string | undefined {
	const d = c.detail?.trim();
	if (!d || d.split(/\s+/).length > 5) return undefined;
	return d.toLowerCase() === c.id.toLowerCase() ? undefined : d;
}

/**
 * What the menu shows (#1024): the search's hits, and under `/` the page's own actions
 * first in the PrismaLens group.
 */
export function menuResult(
	data: ReferenceSearchResult | undefined,
	trigger: Pick<ActiveTrigger, "trigger" | "query">,
	local: readonly LocalCommand[] | undefined,
): ReferenceSearchResult | undefined {
	if (trigger.trigger !== "/") return data;
	const q = trigger.query.toLowerCase();
	const own: ReferenceHit[] = (local ?? [])
		.filter((c) => c.id.startsWith(q))
		.map((c) => ({
			ref: { kind: "command", id: c.id, label: `/${c.id}` },
			...(shortDetail(c) ? { detail: shortDetail(c) } : {}),
			source: "app",
			group: "Commands",
			why: "match",
			score: 1,
		}));
	if (!data)
		return own.length
			? { hits: own, truncated: false, unavailable: [] }
			: undefined;
	const ids = new Set(own.map((h) => h.ref.id));
	const server = data.hits.filter(
		(h) => !(h.source === "app" && ids.has(h.ref.id)),
	);
	return { ...data, hits: [...own, ...server] };
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRoots } from "@prismalens/contracts";

const WORDS = {
	waiting: "waiting",
	opening: "opening",
	open: "ready",
	failed: "failed",
} as const;

/** Past this many, only those not ready are named, and at most this many of them. */
const NAMED_MAX = 4;

/** How far each repository of a starting thread is; null when it opens only one. */
export function openingLine(roots: ThreadRoots["roots"]): string | null {
	const moving = roots.flatMap((r) =>
		r.state ? [`${r.name} ${WORDS[r.state]}`] : [],
	);
	if (moving.length < 2) return null;
	const ready = roots.filter((r) => r.state === "open").length;
	const left =
		moving.length > NAMED_MAX
			? roots.flatMap((r) =>
					r.state && r.state !== "open" ? [`${r.name} ${WORDS[r.state]}`] : [],
				)
			: moving;
	const shown = left.slice(0, NAMED_MAX);
	if (left.length > shown.length)
		shown.push(`${left.length - shown.length} more`);
	const said = `Opening repositories, ${ready} of ${moving.length} ready`;
	return shown.length ? `${said}: ${shown.join(", ")}` : said;
}

/** Every repository of the thread its agent does not have, with why. */
export function notOpenedLine(roots: ThreadRoots["roots"]): string | null {
	const why = new Map<string, string[]>();
	for (const r of roots)
		if (r.skipped) why.set(r.skipped, [...(why.get(r.skipped) ?? []), r.name]);
	const left = Array.from(
		why,
		([reason, names]) => `${names.join(", ")} (${reason})`,
	);
	return left.length ? `Not opened: ${left.join(", ")}` : null;
}

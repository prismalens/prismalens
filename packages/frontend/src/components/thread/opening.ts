// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRoots } from "@prismalens/contracts";

const WORDS = {
	waiting: "waiting",
	opening: "opening",
	open: "ready",
	failed: "failed",
} as const;

/** How far each repository of a starting thread is; null when it opens only one. */
export function openingLine(roots: ThreadRoots["roots"]): string | null {
	const moving = roots.flatMap((r) =>
		r.state ? [`${r.name} ${WORDS[r.state]}`] : [],
	);
	if (moving.length < 2) return null;
	const ready = roots.filter((r) => r.state === "open").length;
	return `Opening repositories, ${ready} of ${moving.length} ready: ${moving.join(", ")}`;
}

/** Every repository of the thread its agent does not have, with why. */
export function notOpenedLine(roots: ThreadRoots["roots"]): string | null {
	const left = roots.flatMap((r) =>
		r.skipped ? [`${r.name} (${r.skipped})`] : [],
	);
	return left.length ? `Not opened: ${left.join(", ")}` : null;
}

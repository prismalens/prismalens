// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Part } from "./kinds/schema";

/**
 * Every state of every part of a surface with the gallery case that draws it. The gallery draws
 * these cases, and the surface's test finds `data-part` in state `data-is` in each one.
 */
export const partStates = (surface: {
	parts: Readonly<Record<string, Part>>;
}): [part: string, state: string, galleryCase: string][] =>
	Object.entries(surface.parts).flatMap(([part, { states }]) =>
		Object.entries(states).map(
			([state, id]) => [part, state, id] as [string, string, string],
		),
	);

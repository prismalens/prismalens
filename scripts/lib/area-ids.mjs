// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The area kind's ids, roots and test tags (packages/frontend/src/registry/kinds/area.ts, #1419),
// shared by its registry guards and scripts/lib/areas.mjs.

/** @typedef {{ id: string, roots: readonly string[] }} Area */

/** The area every page loads; a change that reaches it reaches every area. */
export const CORE = "core";

/** An e2e test file, repo-relative: the Linux runners' journeys and features. */
export const SPEC =
	/^packages\/frontend\/e2e\/(?:journeys\/[^/]+\.spec\.ts|features\/[^/]+\.feature)$/;

/** @param {string} id */
export const parentOf = (id) =>
	id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null;

/** Whether one area holds the other: a parent-level tag covers its descendants' changes, and back. */
export const related = (/** @type {string} */ a, /** @type {string} */ b) =>
	a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/**
 * The areas whose roots hold `path`; a root is a file or a folder, both repo-relative.
 * @param {string} path
 * @param {readonly Area[]} areas
 */
export const ownersOf = (path, areas) =>
	areas
		.filter((a) =>
			a.roots.some(
				(r) => path === r || path.startsWith(`${r.replace(/\/$/, "")}/`),
			),
		)
		.map((a) => a.id);

/**
 * The `@area:<id>` tags in a test file's text: a header comment in a spec, a tag line in a feature.
 * Each is read up to whitespace, so a malformed id is returned as written for the area guard to reject.
 */
export const areaTags = (/** @type {string} */ text) =>
	[
		...new Set([...text.matchAll(/@area:(\S+)/g)].map((m) => String(m[1]))),
	].sort();

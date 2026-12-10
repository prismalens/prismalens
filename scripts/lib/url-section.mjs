// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The route section a visited URL is in: its first path segment, `index` for `/`; none for a non-web URL.
 * e2e/steps/fixtures.ts records it per test, and scripts/lib/e2e-areas.mjs selects specs by it.
 * @param {string} url
 */
export function urlSection(url) {
	let path;
	try {
		const parsed = new URL(url);
		if (!/^https?:$/.test(parsed.protocol)) return undefined;
		path = parsed.pathname;
	} catch {
		return undefined;
	}
	return path.split("/").filter(Boolean)[0] ?? "index";
}

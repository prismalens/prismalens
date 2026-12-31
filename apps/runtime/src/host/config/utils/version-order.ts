// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The one version grammar and order every update surface uses (#1239): a stable `x.y.z` or a
 * nightly `x.y.z-nightly.<yyyymmdd>.<run>`, ordered by semver precedence. The npm launcher
 * carries an inlined copy (scripts/launcher/launcher.mjs) held to the same vectors.
 */

const GRAMMAR =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.([2-9]\d{7})\.(0|[1-9]\d*))?$/;

type Parsed = {
	core: [number, number, number];
	nightly: [number, number] | null;
};

function parse(version: string): Parsed | null {
	const m = GRAMMAR.exec(version);
	if (!m) return null;
	return {
		core: [Number(m[1]), Number(m[2]), Number(m[3])],
		nightly: m[4] === undefined ? null : [Number(m[4]), Number(m[5])],
	};
}

/** `input` with one leading `v` removed when it is a version of the grammar, else null. */
export function parseVersion(input: string): string | null {
	const version = input.startsWith("v") ? input.slice(1) : input;
	return parse(version) ? version : null;
}

/** True for a stable or nightly version of the grammar, written without a `v`. */
export function isReleaseVersion(version: string): boolean {
	return parse(version) !== null;
}

/** Semver precedence: negative when `a` is older, 0 when equal, positive when newer; null if either is outside the grammar. */
export function compareVersions(a: string, b: string): number | null {
	const x = parse(a);
	const y = parse(b);
	if (!x || !y) return null;
	for (let i = 0; i < 3; i++)
		if (x.core[i] !== y.core[i]) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
	// A release sorts above its own prereleases.
	if (!x.nightly || !y.nightly)
		return (x.nightly ? -1 : 0) - (y.nightly ? -1 : 0);
	return x.nightly[0] - y.nightly[0] || x.nightly[1] - y.nightly[1];
}

/** True only when both are versions of the grammar and `latest` is newer. */
export function isNewer(latest: string, current: string): boolean {
	return (compareVersions(latest.trim(), current.trim()) ?? 0) > 0;
}

/** True only when both are versions of the grammar and `target` is older. */
export function isOlder(target: string, current: string): boolean {
	return (compareVersions(target.trim(), current.trim()) ?? 0) < 0;
}

/** True for a nightly build (`0.5.6-nightly.20261111.1`). */
export function isNightlyVersion(version: string): boolean {
	return parse(version)?.nightly != null;
}

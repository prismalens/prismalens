// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The one version grammar and order every update surface uses (#1239): a stable `x.y.z` or a
 * nightly `x.y.z-nightly.<yyyymmdd>.<run>`, ordered by semver precedence. The npm launcher
 * carries an inlined copy (scripts/launcher/launcher.mjs) held to the same vectors.
 */

import semver from "semver";

const GRAMMAR =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.([2-9]\d{7})\.(0|[1-9]\d*))?$/;

// semver refuses numbers it cannot order exactly; the grammar alone would take them.
const inGrammar = (version: string): boolean =>
	GRAMMAR.test(version) && semver.valid(version) !== null;

/** `input` with one leading `v` removed when it is a version of the grammar, else null. */
export function parseVersion(input: string): string | null {
	const version = input.startsWith("v") ? input.slice(1) : input;
	return inGrammar(version) ? version : null;
}

/** True for a stable or nightly version of the grammar, written without a `v`. */
export function isReleaseVersion(version: string): boolean {
	return inGrammar(version);
}

/** Semver precedence: negative when `a` is older, 0 when equal, positive when newer; null if either is outside the grammar. */
export function compareVersions(a: string, b: string): number | null {
	return inGrammar(a) && inGrammar(b) ? semver.compare(a, b) : null;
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
	return inGrammar(version) && semver.prerelease(version) !== null;
}

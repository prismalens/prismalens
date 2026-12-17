// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The oldest Node.js the npm launcher and the installable packages run on: the one place to raise.
 * `engines.node` in every package.json, the launcher's refusal, the READMEs and the docs
 * contract state it; scripts/node-floor.test.mjs fails when one disagrees.
 */
export const NODE_FLOOR = "24.15.0";

/** True when `version` ("24.14.1" or "v24.14.1") is older than the floor. */
export function belowNodeFloor(version, floor = NODE_FLOOR) {
	const parts = (v) => v.replace(/^v/, "").split(".").map(Number);
	const have = parts(version);
	const need = parts(floor);
	for (let i = 0; i < 3; i++) {
		if ((have[i] ?? 0) !== need[i]) return (have[i] ?? 0) < need[i];
	}
	return false;
}

/** What the launcher prints, and exits 1 with, below the floor. */
export function nodeFloorRefusal(version = process.versions.node) {
	return `PrismaLens requires Node.js ${NODE_FLOOR} or later; this is ${version.replace(/^v/, "")}. Download: https://nodejs.org/en/download`;
}

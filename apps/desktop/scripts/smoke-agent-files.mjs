// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Prints how the packed app names the agent adapters inside its archive, once two reads agree. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const pkg = process.argv[2];
const { agentPair } = await import(
	pathToFileURL(
		join(
			pkg,
			"node_modules/@prismalens/api/dist/src/core/harness/agent-readiness.js",
		),
	).href
);
for (const id of ["claude-code", "codex"]) {
	// This program stands in for the agent's CLI, which a CI runner doesn't have.
	const settings = { binaryPaths: { [id]: process.execPath } };
	const first = agentPair(id, settings);
	assert.match(
		first.adapter?.[0] ?? "no adapter",
		/\.asar[\\/]/,
		`${id}'s shipped adapter is not in the archive`,
	);
	assert.deepEqual(
		agentPair(id, settings),
		first,
		`${id}'s files read differently the second time`,
	);
	console.log(JSON.stringify([id, first]));
}

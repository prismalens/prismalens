// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

function syncFacts(pkg, patch, files = [{ filename: "src/agent.ts", patch }]) {
	const box = mkdtempSync(join(tmpdir(), "pl-facts-sync-"));
	try {
		const put = (path, text) => {
			const file = join(box, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
			return file;
		};
		mkdirSync(join(box, "scripts"));
		for (const file of ["agent-facts.mjs", "agent-pins.mjs"])
			copyFileSync(
				fileURLToPath(new URL(file, import.meta.url)),
				join(box, "scripts", file),
			);
		put(
			"packages/@prismalens/providers/src/agent/opencode/pin.json",
			JSON.stringify({
				cli: { package: pkg, version: "2.0.0", channel: "npm" },
			}),
		);
		put(
			"packages/@prismalens/agent-adapters/package.json",
			JSON.stringify({ devDependencies: {} }),
		);
		put(
			"packages/@prismalens/config/dist/providers/harness.js",
			`export const HARNESS_REGISTRY = { opencode: { id: "opencode", channel: { npm: ${JSON.stringify(pkg)} }, facts: { rewindVia: { value: { nested: true }, via: "source", verifiedAt: { cli: "1.0.0", adapter: null }, where: "source.ts" } } } };
export const staleFacts = (facts, at) => Object.entries(facts).filter(([, f]) => f.verifiedAt.cli !== at.cli).map(([n, f]) => \`\${n} (\${f.via}, checked on cli \${f.verifiedAt.cli})\`);`,
		);
		const original =
			'export const facts = { rewindVia: { value: { nested: true }, via: "source", verifiedAt: { cli: "1.0.0", adapter: null } } };\n';
		const factFile = put(
			"packages/@prismalens/agent-host/src/registry/agents/opencode.ts",
			original,
		);
		const moved = put(
			"moved.json",
			JSON.stringify([{ package: pkg, current: "1.0.0", version: "2.0.0" }]),
		);
		const preload = put(
			"fetch.mjs",
			`globalThis.fetch = async () => ({ ok: true, json: async () => ({ files: ${JSON.stringify(files)} }) });`,
		);
		const body = put("body.md", "");
		const result = spawnSync(
			process.execPath,
			[
				"--import",
				pathToFileURL(preload).href,
				join(box, "scripts/agent-facts.mjs"),
				"sync",
				"--body",
				body,
			],
			{ cwd: box, encoding: "utf8", env: { ...process.env, MOVED: moved } },
		);
		assert.equal(result.status, 0, result.stderr);
		return {
			original,
			fact: readFileSync(factFile, "utf8"),
			body: readFileSync(body, "utf8"),
		};
	} finally {
		rmSync(box, { recursive: true, force: true });
	}
}

const factLine =
	"- opencode: rewindVia (source, checked on cli 1.0.0), read in `source.ts`";

test("sync holds a stale fact when a source file has no patch", () => {
	const result = syncFacts("opencode-ai", undefined, [
		{ filename: "src/logo.png" },
	]);
	assert.equal(result.fact, result.original);
	assert.equal(
		result.body.includes("the `agent facts not re-verified` check stays red"),
		true,
	);
	assert.equal(result.body.includes(factLine), true);
});

test("sync moves a stale fact when the source comparison is quiet", () => {
	const result = syncFacts("opencode-ai", "@@ -1 +1 @@\n-old\n+new");
	assert.equal(
		result.fact,
		result.original.replace('cli: "1.0.0"', 'cli: "2.0.0"'),
	);
	assert.equal(
		result.body.includes(
			"so the bump moved their `verifiedAt` to the new pins:",
		),
		true,
	);
	assert.equal(result.body.includes(factLine), true);
	assert.equal(
		result.body.includes("No source-read fact is left to re-read."),
		true,
	);
});

test("sync holds a stale fact when a watched line changes", () => {
	const result = syncFacts("opencode-ai", "@@ -1 +1 @@\n-old\n+cancel");
	assert.equal(result.fact, result.original);
	assert.equal(
		result.body.includes("the `agent facts not re-verified` check stays red"),
		true,
	);
	assert.equal(result.body.includes(factLine), true);
});

test("sync holds a stale fact when the moved package has no source", () => {
	const result = syncFacts("example-python-agent", "@@ -1 +1 @@\n-old\n+new");
	assert.equal(result.fact, result.original);
	assert.equal(
		result.body.includes("the `agent facts not re-verified` check stays red"),
		true,
	);
	assert.equal(result.body.includes(factLine), true);
});

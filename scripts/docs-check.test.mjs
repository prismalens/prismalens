// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import {
	checkDoc,
	gitFiles,
	privateNotes,
	repoContext,
	run,
} from "./docs-check.mjs";

const real = { pathExists: () => true, scriptExists: () => true };

test("a long doc passes: prose has no length limit", () => {
	const long = "word\n".repeat(5000);
	assert.deepEqual(checkDoc("AGENTS.md", long, real), []);
	assert.deepEqual(checkDoc("NEW.md", long, real), []);
});

test("a link to a missing file fails; a web link and a fenced example pass", () => {
	const none = { pathExists: () => false, scriptExists: () => false };
	assert.deepEqual(
		checkDoc(
			"README.md",
			"[a](docs/gone.md#x) [b](https://example.com/a.md)\n```\n[c](fenced.md) `pnpm gone`\n```\n",
			none,
		),
		[
			"README.md:1: names `docs/gone.md`, which does not exist (another repo's file is written `repo:path`)",
		],
	);
});

test("a doc under docs/internals/ fails on a missing path and a missing script", () => {
	const none = { pathExists: () => false, scriptExists: () => false };
	assert.deepEqual(
		checkDoc(
			"docs/internals/03_threads.md",
			"`scripts/gone.mjs` runs `pnpm gone`.\n",
			none,
		),
		[
			"docs/internals/03_threads.md:1: names `scripts/gone.mjs`, which does not exist (another repo's file is written `repo:path`)",
			"docs/internals/03_threads.md:1: names `pnpm gone`, which is not a script",
		],
	);
});

test("a path that no longer exists fails; another repo's `repo:path` is skipped", () => {
	const ctx = {
		...real,
		pathExists: (_doc, p) => p !== "scripts/setup-repo.sh",
	};
	assert.deepEqual(
		checkDoc(
			"README.md",
			"Run `scripts/setup-repo.sh`, then read `prismalens.io:docs/POLICY.md`.\n",
			ctx,
		),
		[
			"README.md:1: names `scripts/setup-repo.sh`, which does not exist (another repo's file is written `repo:path`)",
		],
	);
});

test("a pnpm script the root does not have fails: `pnpm ui:check:static` lives in the frontend", () => {
	const ctx = {
		...real,
		scriptExists: (_doc, pkg, s) =>
			pkg === "@prismalens/frontend" && s === "ui:check:static",
	};
	assert.deepEqual(
		checkDoc(
			"AGENTS.md",
			"Run `pnpm ui:check:static`, or `pnpm --filter @prismalens/frontend ui:check:static`.\n",
			ctx,
		),
		["AGENTS.md:1: names `pnpm ui:check:static`, which is not a script"],
	);
});

test("the repo's own docs pass", () => {
	assert.deepEqual(run(dirname(import.meta.dirname)), []);
});

test("in this repo, paths resolve from the root, the doc or a gitignored output", () => {
	const root = dirname(import.meta.dirname);
	const ctx = repoContext(root, gitFiles(root));
	assert.deepEqual(
		[
			ctx.pathExists("AGENTS.md", "scripts/setup-repo.sh"),
			ctx.pathExists("AGENTS.md", "scripts/ci-plan.mjs"),
			ctx.pathExists("apps/web/e2e/README.md", "e2e/.features-gen/"),
		],
		[false, true, true],
	);
});

test("in this repo, unfiltered `pnpm ui:check:static` resolves only inside the frontend", () => {
	const root = dirname(import.meta.dirname);
	const ctx = repoContext(root, gitFiles(root));
	assert.deepEqual(
		[
			ctx.scriptExists("AGENTS.md", null, "ui:check:static"),
			ctx.scriptExists(
				"apps/web/design/GUIDELINES.md",
				null,
				"ui:check:static",
			),
			ctx.scriptExists("AGENTS.md", "@prismalens/frontend", "ui:check:static"),
		],
		[false, true, true],
	);
});

test("a comment pointing at private notes fails: the CodeRabbit revert note", () => {
	const notes = ["~/ai", "context/state/valve-revert.md"].join("-");
	assert.deepEqual(
		privateNotes(
			".coderabbit.yaml",
			`enabled: false
# The revert is one commit, see ${notes}.
`,
		),
		[
			".coderabbit.yaml:2: points at an agent's private notes; put the record in an issue",
		],
	);
});

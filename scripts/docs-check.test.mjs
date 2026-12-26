// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	checkDoc,
	countWords,
	gitFiles,
	namesOutsiders,
	outsideNames,
	privateNotes,
	repoContext,
	retiredKb,
	run,
} from "./docs-check.mjs";

const real = { pathExists: () => true, scriptExists: () => true };

test("words inside a fenced block do not count toward the budget", () => {
	assert.equal(countWords("one two\n```bash\nthree four five\n```\nsix\n"), 3);
});

test("a doc over its budget fails with its count and budget", () => {
	assert.deepEqual(checkDoc("AGENTS.md", "a b c d\n", 3, real), [
		"AGENTS.md: 4 words, budget 3; cut, or move detail to a reference the core links",
	]);
});

test("a doc with no budget fails, so a new doc is a deliberate size", () => {
	assert.deepEqual(checkDoc("NEW.md", "a b\n", undefined, real), [
		"NEW.md: no word budget; add it to scripts/docs-budgets.json (it has 2 words)",
	]);
});

test("a doc under docs/internals/ needs no budget, and a budget for one fails", () => {
	const long = "word ".repeat(5000);
	assert.deepEqual(
		checkDoc("docs/internals/00_glossary.md", long, undefined, real),
		[],
	);
	assert.deepEqual(checkDoc("docs/internals/new.md", "a b\n", 100, real), [
		"docs/internals/new.md: has a word budget; docs/internals/ takes none, so remove it from scripts/docs-budgets.json",
	]);
	assert.deepEqual(checkDoc("docs/internals.md", "a b\n", undefined, real), [
		"docs/internals.md: no word budget; add it to scripts/docs-budgets.json (it has 2 words)",
	]);
});

test("a doc under docs/internals/ still fails on a dated line, a missing path and a missing script", () => {
	const none = { pathExists: () => false, scriptExists: () => false };
	assert.deepEqual(
		checkDoc(
			"docs/internals/03_threads.md",
			"Since #58, `scripts/gone.mjs` runs `pnpm gone`.\n",
			undefined,
			none,
		),
		[
			'docs/internals/03_threads.md:1: "Since #58" is history; state the rule as it stands and leave the story to git or an issue',
			"docs/internals/03_threads.md:1: names `scripts/gone.mjs`, which does not exist (another repo's file is written `repo:path`)",
			"docs/internals/03_threads.md:1: names `pnpm gone`, which is not a script",
		],
	);
});

test("a dated policy line fails: the test-first rule that outlived its policy", () => {
	assert.deepEqual(
		checkDoc(
			"CONTRIBUTING.md",
			"2. **Work test-first (repo policy since #58)**\n",
			100,
			real,
		),
		[
			'CONTRIBUTING.md:1: "since #58" is history; state the rule as it stands and leave the story to git or an issue',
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
			100,
			ctx,
		),
		[
			"README.md:1: names `scripts/setup-repo.sh`, which does not exist (another repo's file is written `repo:path`)",
		],
	);
});

test("a pnpm script the root does not have fails: `pnpm ui:check` lives in the frontend", () => {
	const ctx = {
		...real,
		scriptExists: (_doc, pkg, s) =>
			pkg === "@prismalens/frontend" && s === "ui:check",
	};
	assert.deepEqual(
		checkDoc(
			"AGENTS.md",
			"Run `pnpm ui:check`, or `pnpm --filter @prismalens/frontend ui:check`.\n",
			100,
			ctx,
		),
		["AGENTS.md:1: names `pnpm ui:check`, which is not a script"],
	);
});

const repo = dirname(import.meta.dirname);
const outsiders = outsideNames(gitFiles(repo), (f) =>
	readFileSync(join(repo, f), "utf8"),
);

test("a line under docs/internals/ that names an agent, a code host or a sign-in account fails", () => {
	for (const name of [
		...["Claude", "Codex", "OpenCode", "Antigravity", "Gemini", "Cursor"],
		...["Grok", "GitHub", "GitLab", "Bitbucket", "Google", "claude-code"],
	])
		assert.deepEqual(
			namesOutsiders(
				"docs/internals/02_agents.md",
				`# Agents\n\nA run on ${name} waits.\n`,
				outsiders,
			),
			[
				`docs/internals/02_agents.md:3: names ${name}; state the rule for every agent, code host or service`,
			],
		);
});

test("internals may name platforms and what PrismaLens is built with, and other docs may name an agent", () => {
	const built =
		"NestJS, Prisma, SQLite, Electron, Playwright, Windows, macOS, Linux; the text cursor, a local agent, a git host.\n";
	assert.deepEqual(
		namesOutsiders("docs/internals/01_architecture.md", built, outsiders),
		[],
	);
	assert.deepEqual(namesOutsiders("README.md", "Claude Code\n", outsiders), []);
});

test("an account's name of two words is read whole", () => {
	const provider =
		"packages/@prismalens/providers/src/agent/acme/acme.provider.ts";
	const read = (f) =>
		f === provider ? '\tname: "Acme",\n\t\tlabel: "Blue Sky account",\n' : "[]";
	assert.deepEqual(outsideNames([provider], read), [
		"acme",
		"Acme",
		"Blue Sky",
	]);
});

test("the whole check refuses an account's two-word name, wrapped over two lines, in a repo's internals", () => {
	const root = mkdtempSync(join(tmpdir(), "docs-check-"));
	const files = {
		"packages/@prismalens/providers/src/agent/acme/acme.provider.ts":
			'\tname: "Acme",\n\t\tlabel: "Blue Sky account",\n',
		"packages/@prismalens/config/src/acp-registry.json": "[]",
		"package.json": '{ "scripts": {} }',
		"packages/cli/package.json": '{ "keywords": [], "scripts": {} }',
		".github/positioning.json": '{ "npmKeywords": [] }',
		"scripts/docs-budgets.json": '{ "budgets": {} }',
		"docs/internals/02_agents.md":
			"# Agents\n\nA run signs in to Blue\nSky first.\n",
	};
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(join(root, dirname(file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	execFileSync("git", ["init", "-q"], { cwd: root });
	execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
	assert.deepEqual(run(root), [
		"docs/internals/02_agents.md:3: names Blue Sky; state the rule for every agent, code host or service",
	]);
});

test("a name wrapped onto the next line fails at the line it starts on; a new paragraph is not the same name", () => {
	const file = "docs/internals/02_agents.md";
	assert.deepEqual(
		namesOutsiders(file, "# Agents\n\nA run on Blue\n  Sky waits.\n", [
			"Blue Sky",
		]),
		[
			`${file}:3: names Blue Sky; state the rule for every agent, code host or service`,
		],
	);
	assert.deepEqual(namesOutsiders(file, "Blue\n\nSky\n", ["Blue Sky"]), []);
});

test("the rule about scheduled runs may name the one token it drops, in its two pages and in those words only", () => {
	const rule = "A scheduled run gets no GitHub token.\n";
	const refused = (file, line) => [
		`${file}:${line}: names GitHub; state the rule for every agent, code host or service`,
	];
	assert.deepEqual(
		[
			namesOutsiders("docs/internals/03_threads.md", rule, outsiders),
			namesOutsiders("docs/internals/08_trust.md", rule, outsiders),
			namesOutsiders("docs/internals/02_agents.md", rule, outsiders),
			namesOutsiders(
				"docs/internals/08_trust.md",
				`${rule}\nGitHub is a host.\n`,
				outsiders,
			),
		],
		[
			[],
			[],
			refused("docs/internals/02_agents.md", 1),
			refused("docs/internals/08_trust.md", 3),
		],
	);
});

test("a registry with no provider to read fails instead of allowing every name", () => {
	assert.throws(() => outsideNames(["a.ts"], () => ""), {
		message: "no registered provider found",
	});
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
			ctx.pathExists("packages/frontend/e2e/README.md", "e2e/.features-gen/"),
		],
		[false, true, true],
	);
});

test("in this repo, unfiltered `pnpm ui:check` resolves only inside the frontend", () => {
	const root = dirname(import.meta.dirname);
	const ctx = repoContext(root, gitFiles(root));
	assert.deepEqual(
		[
			ctx.scriptExists("AGENTS.md", null, "ui:check"),
			ctx.scriptExists(
				"packages/frontend/design/GUIDELINES.md",
				null,
				"ui:check",
			),
			ctx.scriptExists("AGENTS.md", "@prismalens/frontend", "ui:check"),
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

test("a pointer at the retired knowledge base or an ADR fails, in code and Markdown alike", () => {
	const adr = ["ADR", "0004 §8"].join(" ");
	const kb = ["prismalens", "kb"].join("-");
	assert.deepEqual(
		retiredKb(
			"packages/api/src/a.ts",
			`const a = 1;\n// Device pairing (${adr}).\n`,
		),
		[
			"packages/api/src/a.ts:2: points at the retired knowledge base; state the rule as the code has it",
		],
	);
	assert.deepEqual(retiredKb("docs/x.md", `see ${kb}\n`), [
		"docs/x.md:1: points at the retired knowledge base; state the rule as the code has it",
	]);
	assert.deepEqual(retiredKb("packages/cli/CHANGELOG.md", `${adr}\n`), []);
});

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	findWarnings,
	readAllowlist,
	unexpected,
} from "./lib/warning-lines.mjs";

const GATE = join(dirname(fileURLToPath(import.meta.url)), "warnings-gate.mjs");
const E2E_LIST = join(dirname(GATE), "warnings", "e2e.json");

/** Runs the gate for `check` over a node child that prints `lines` and exits `code`. */
function gate(check, lines, code = 0) {
	const script = `for (const l of ${JSON.stringify(lines)}) console.log(l); process.exit(${code});`;
	return spawnSync(
		process.execPath,
		[GATE, check, "--", process.execPath, "-e", script],
		{ encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } },
	);
}

for (const [check, line, named] of [
	[
		"install",
		" WARN  deprecated left-pad@1.3.0: use String.prototype.padStart",
		"pnpm: deprecated left-pad@1.3.0",
	],
	[
		"build",
		"(!) A fixture's brand new bundler warning",
		"vite: A fixture's brand new bundler warning",
	],
	[
		"unit",
		'WARN: a fixture logged a new warning {"context":"Fixture"}',
		"pino: [Fixture] a fixture logged a new warning",
	],
	[
		"unit",
		'6:06:59 AM [vite] (ssr) warning: invalid import "./a-fixture.js". A fixture\'s variable import',
		'vite: invalid import "./a-fixture.js". A fixture\'s variable import',
	],
])
	test(`the ${check} check fails on a warning its allowlist does not name, and names it`, () => {
		const r = gate(check, ["ok", line]);
		assert.equal(r.status, 1);
		assert.match(
			r.stderr,
			new RegExp(
				`::error::warnings-gate ${check}: 1 warning line\\(s\\) no entry in scripts/warnings/${check}\\.json names`,
			),
		);
		assert.ok(r.stderr.includes(`  ${named}`), r.stderr);
		assert.ok(
			r.stdout.includes(line),
			"the command's own output passes through",
		);
	});

test("the build check passes on a warning build.json names", () => {
	const r = gate("build", [
		"(!) Some chunks are larger than 500 kB after minification. Consider:",
	]);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /warnings-gate build: no unexpected warning/);
});

test("the command's own exit code wins over a clean report", () => {
	assert.equal(gate("build", ["no warning"], 3).status, 3);
});

test("--log reads a saved CI log, timestamps and colour codes stripped", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-warnings-gate-"));
	const log = join(dir, "job.log");
	writeFileSync(
		log,
		"2026-12-08T16:53:36.1234567Z \x1b[33m WARN  deprecated a@1\x1b[39m\n",
	);
	const r = spawnSync(process.execPath, [GATE, "install", "--log", log], {
		encoding: "utf8",
		env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
	});
	assert.equal(r.status, 1);
	assert.ok(r.stderr.includes("  pnpm: deprecated a@1"), r.stderr);
});

test("findWarnings reads each source's line, a Vitest console message and a boxed notice once each", () => {
	const text = [
		'WARN: gateway: busy {"context":"Gateway"}',
		'{"level":50,"time":1,"context":"Cron","msg":"A cron pass failed"}',
		'{"level":30,"time":1,"context":"Cron","msg":"info only"}',
		"(node:4176) [DEP0190] DeprecationWarning: Passing args",
		" WARNING  no output files found for task a#test.",
		"[INEFFECTIVE_DYNAMIC_IMPORT] src/a.ts is dynamically imported",
		'Warning: Route file "a.test.ts" does not export a Route.',
		"stderr | src/a.test.tsx > renders",
		"An update to A inside a test was not wrapped in act(...).",
		"",
		"╭ Warning ───╮",
		"│            │",
		"│   Ignored build scripts: x.   │",
		"╰────────────╯",
		"✓ returns an error when WARN is in a test name",
	].join("\n");
	assert.deepEqual(
		findWarnings(text).map((w) => `${w.kind}: ${w.message}`),
		[
			"pino: [Gateway] gateway: busy",
			"pino: [Cron] A cron pass failed",
			"node: [DEP0190] DeprecationWarning: Passing args",
			"turbo: no output files found for task a#test.",
			"vite: [INEFFECTIVE_DYNAMIC_IMPORT] src/a.ts is dynamically imported",
			'warning: Route file "a.test.ts" does not export a Route.',
			"console: src/a.test.tsx: An update to A inside a test was not wrapped in act(...).",
			"box: Ignored build scripts: x.",
		],
	);
});

test("unexpected keeps only the warnings no entry's match names", () => {
	const ws = [
		{ kind: "pino", message: "[Known] expected", line: 1 },
		{ kind: "pino", message: "[New] surprise", line: 2 },
	];
	assert.deepEqual(
		unexpected(ws, [{ match: "^pino: \\[Known\\] ", why: "x", ref: "#1" }]),
		[ws[1]],
	);
});

// The API names the route in its error line (`orpcErrorLine`), so an entry has to allow for one.
const READ_GONE =
	"\nInvalid `prisma.threadRead.upsert()` invocation:\n\n\nForeign key constraint violated on the foreign key";
const DRAFT_SLOW =
	"\nInvalid `prisma.composerDraft.create()` invocation:\n\n\nOperation has timed out";
for (const [says, msg, named] of [
	["a route", `POST /threads/{id}/read: ${READ_GONE}`, true],
	["no path", `POST (no path): ${DRAFT_SLOW}`, true],
	["no route", READ_GONE, false],
	["other words after the route", `POST /x: again: ${READ_GONE}`, false],
])
	test(`e2e.json ${named ? "names" : "does not name"} a known oRPC failure logged with ${says}`, () => {
		const found = findWarnings(
			JSON.stringify({
				level: 50,
				context: "oRPC",
				msg: `oRPC Error: ${msg}`,
			}),
		);
		assert.equal(found.length, 1);
		assert.deepEqual(
			unexpected(found, readAllowlist(E2E_LIST)),
			named ? [] : found,
		);
	});

test("a multi-line pino message is one line of text, so an entry names its whole text", () => {
	const rec = JSON.stringify({
		level: 50,
		context: "ExceptionsHandler",
		msg: "\nInvalid `prisma.composerDraft.create()` invocation:\n\n\nOperation has timed out",
	});
	assert.deepEqual(findWarnings(rec), [
		{
			kind: "pino",
			message:
				"[ExceptionsHandler] Invalid `prisma.composerDraft.create()` invocation: Operation has timed out",
			line: 1,
		},
	]);
});

test("a pino message that starts with a line break is named by its next line", () => {
	assert.deepEqual(
		findWarnings(
			"ERROR: \nInvalid `tx.a.updateMany()` invocation in\n/x/stop.ts:61:26\nWARN: next",
		),
		[
			{
				kind: "pino",
				message: "Invalid `tx.a.updateMany()` invocation in",
				line: 1,
			},
			{ kind: "pino", message: "next", line: 4 },
		],
	);
});

test("every message in a batched Vitest stderr block counts, not only the first", () => {
	const block = [
		"stderr | src/launcher.test.ts > starts",
		"launcher: could not start the app",
		"Unexpected network request to example.com",
		"",
		" ✓ src/launcher.test.ts (3 tests) 12ms",
	];
	const r = gate("unit", block);
	assert.equal(r.status, 1, r.stdout);
	assert.ok(
		r.stderr.includes(
			"  console: src/launcher.test.ts: Unexpected network request to example.com",
		),
		r.stderr,
	);
	assert.ok(!r.stderr.includes("launcher: could not"), r.stderr);
	assert.equal(
		gate("unit", [...block.slice(0, 2), ...block.slice(3)]).status,
		0,
	);
});

test("a React act warning's explanation paragraphs and indented stack lines are one message", () => {
	const text = [
		"stderr | src/components/Sidebar.test.tsx > offers a download",
		"An update to Hint inside a test was not wrapped in act(...).",
		"",
		"When testing, code that causes React state updates should be wrapped into act(...):",
		"",
		"act(() => {",
		"  /* fire events that update state */",
		"});",
		"/* assert on the output */",
		"",
		"This ensures that you're testing the behavior the user would see in the browser.",
		"TypeError: x is not a function",
		"    at render (src/a.tsx:1:1)",
		"",
		" ✓ src/components/Sidebar.test.tsx (2 tests) 9ms",
	].join("\n");
	assert.deepEqual(
		findWarnings(text).map((w) => w.message),
		[
			"src/components/Sidebar.test.tsx: An update to Hint inside a test was not wrapped in act(...).",
			"src/components/Sidebar.test.tsx: TypeError: x is not a function",
		],
	);
});

/** A console block as Vitest prints it when another file's result lands inside the message `cut` splits. */
const cutBlock = (before, after, between = []) => [
	"stderr | src/components/settings/HarnessSettings.turnLimit.test.tsx > saves > sends that one value",
	"An update to SelectProvider inside a test was not wrapped in act(...).",
	"",
	`${before} ✓ src/components/usage/UsageLimitsPanel.test.tsx (8 tests) 229ms`,
	...between,
	after,
	"",
	"When testing, code that causes React state updates should be wrapped into act(...):",
	"",
	" ✓ src/components/settings/HarnessSettings.turnLimit.test.tsx (4 tests) 1166ms",
];

test("a named warning cut in two by another file's result still passes", () => {
	const named =
		"An update to ForwardRef(SelectItem) inside a test was not wrapped in act(";
	for (const between of [
		[],
		["     ✓ shows both limits 512ms", " ✓ ui-budget.test.ts (13 tests) 553ms"],
	]) {
		const r = gate("unit", cutBlock(named, "...).", between));
		assert.equal(r.status, 0, r.stderr);
	}
});

test("an unnamed warning cut in two still fails, named in full", () => {
	const file = "src/components/settings/HarnessSettings.turnLimit.test.tsx";
	const r = gate(
		"unit",
		cutBlock("Each child in a list should", " have a unique key"),
	);
	assert.equal(r.status, 1, r.stdout);
	assert.deepEqual(
		r.stderr.split(/\r?\n/).filter((l) => l.startsWith("  ")),
		[`  console: ${file}: Each child in a list should have a unique key`],
	);
});

test("a message cut at its last character hides nothing after it", () => {
	const block = cutBlock(
		"An update to A inside a test was not wrapped in act(...).",
		"",
	);
	block.splice(-1, 0, "A brand new warning", "");
	assert.deepEqual(
		findWarnings(block.join("\n")).map((w) => [
			w.message.split(": ")[1],
			w.line,
		]),
		[
			[
				"An update to SelectProvider inside a test was not wrapped in act(...).",
				2,
			],
			["An update to A inside a test was not wrapped in act(...).", 4],
			["A brand new warning", 9],
		],
	);
});

test("a block's own first line cut in two still names its file", () => {
	const r = findWarnings(
		[
			"stderr | src/a.te ✓ src/b.test.ts (1 test) 5ms",
			"st.tsx > renders",
			"A brand new warning",
			"",
			" ✓ src/a.test.tsx (1 test) 5ms",
		].join("\n"),
	);
	assert.deepEqual(r, [
		{
			kind: "console",
			message: "src/a.test.tsx: A brand new warning",
			line: 3,
		},
	]);
});

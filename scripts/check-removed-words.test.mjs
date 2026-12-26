// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { problems, removedWords } from "./check-removed-words.mjs";

test("counts a removed word in a tracked file, and not in an allowed path", () => {
	const root = mkdtempSync(join(tmpdir(), "removed-words-"));
	try {
		const put = (file, text) => {
			mkdirSync(join(root, dirname(file)), { recursive: true });
			writeFileSync(join(root, file), text);
		};
		put("src/a.ts", "// the incident page\nconst serviceId = 1;\n");
		put("src/ok.ts", "node.addEventListener(); // alert box, serviceCheck\n");
		put("docs/CHANGELOG.md", "Removed incidents.\n");
		const git = (...args) =>
			execFileSync("git", args, { cwd: root, windowsHide: true });
		git("init", "-q");
		git("add", ".");
		assert.deepEqual(removedWords(root), { "src/a.ts": 2 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("an allowed match does not hide another removed word on its line", () => {
	const root = mkdtempSync(join(tmpdir(), "removed-words-"));
	try {
		writeFileSync(join(root, "ok.ts"), "// opens the alert dialog\n");
		writeFileSync(
			join(root, "bad.ts"),
			"const serviceId = 1; // opens the alert dialog\n",
		);
		const git = (...args) =>
			execFileSync("git", args, { cwd: root, windowsHide: true });
		git("init", "-q");
		git("add", ".");
		assert.deepEqual(removedWords(root), { "bad.ts": 1 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("fails a file over its baseline and passes one at or under it", () => {
	assert.deepEqual(problems({ a: 2, b: 1 }, { a: 2, b: 3 }), []);
	assert.deepEqual(problems({ a: 3, c: 1 }, { a: 2 }), [
		"a: 3 line(s) use a removed word, 2 allowed",
		"c: 1 line(s) use a removed word, 0 allowed",
	]);
});

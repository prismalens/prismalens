// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	checkoutProblem,
	finishedTurns,
	parseReceipt,
	parseWorktrees,
	refOf,
	renderReport,
	tabsOf,
} from "./lib.mjs";

test("parseReceipt reads CRLF key=value lines into an object", () => {
	assert.deepEqual(
		parseReceipt(
			"version=0.5.7\r\nchannel=installer\r\nbin_dir=C:\\x\\bin\r\n",
		),
		{ version: "0.5.7", channel: "installer", bin_dir: "C:\\x\\bin" },
	);
});

test("parseReceipt splits on the first = and ignores lines without = or with an empty key", () => {
	assert.deepEqual(
		parseReceipt("url=https://x/?a=b=c\nnoequals\n=orphan\nchannel=installer"),
		{ url: "https://x/?a=b=c", channel: "installer" },
	);
});

const porcelain = [
	"worktree C:/repo",
	"HEAD aaa111",
	"branch refs/heads/main",
	"",
	"worktree C:/repo/.wt/one",
	"HEAD bbb222",
	"detached",
	"",
].join("\r\n");

test("parseWorktrees returns path, head and branch per block in order, with an empty branch when detached", () => {
	assert.deepEqual(parseWorktrees(porcelain), [
		{ path: "C:/repo", head: "aaa111", branch: "refs/heads/main" },
		{ path: "C:/repo/.wt/one", head: "bbb222", branch: "" },
	]);
});

test("parseWorktrees reads LF input the same as CRLF", () => {
	assert.deepEqual(
		parseWorktrees(porcelain.replaceAll("\r\n", "\n")),
		parseWorktrees(porcelain),
	);
	assert.equal(
		parseWorktrees(porcelain.replaceAll("\r\n", "\n"))[1].path,
		"C:/repo/.wt/one",
	);
});

test("parseWorktrees returns an empty array for empty input", () => {
	assert.deepEqual(parseWorktrees(""), []);
});

const snapshot = [
	'- link "Send" [ref=e1]',
	'- button "Send" [disabled, ref=e20]',
	'- combobox "Ask anything" [expanded=false, ref=e15]: ',
	"  - group",
	'    - button "Model: HaikuX5X5" [expanded=false, ref=e150]',
	'    - button "Model: Haiku 5X5" [expanded=false, ref=e151]',
	'    - button "Model: Haiku 5.5" [expanded=false, ref=e152]',
	'- button "Send" [ref=e21]',
	'- button "Send" [ref=e22]',
].join("\n");

test("refOf skips disabled lines and other roles, returning the first enabled exact match", () => {
	assert.equal(refOf(snapshot, "button", "Send"), "@e21");
});

test("refOf matches a string name literally, not as a regex, on nested lines", () => {
	assert.equal(refOf(snapshot, "button", "Model: Haiku 5.5"), "@e152");
});

test("refOf requires an exact string match, not a substring", () => {
	assert.equal(refOf(snapshot, "button", "Model"), null);
});

test("refOf tests a RegExp name against the quoted name", () => {
	assert.equal(refOf(snapshot, "combobox", /^Ask/), "@e15");
});

test("refOf returns null when the role does not match", () => {
	assert.equal(refOf(snapshot, "link", "Ask anything"), null);
});

test("finishedTurns counts only buttons named Worked for <anything>", () => {
	const text = [
		'- button "Worked for 7s" [ref=e3]',
		'  - button "Worked for 1m 3s" [expanded=false, ref=e9]',
		'- paragraph "Worked for nothing"',
		'- button "Send" [ref=e4]',
		"Worked for 2s",
	].join("\n");
	assert.equal(finishedTurns(text), 2);
});

const before = {
	head: "abc123",
	status: "",
	hasFile: false,
	worktrees: [{}, {}],
};
const clean = {
	head: "abc123",
	status: "",
	hasFile: false,
	worktrees: [{}, {}, {}],
};

test("checkoutProblem returns an empty string when the checkout is untouched and one worktree was added", () => {
	assert.equal(checkoutProblem(before, clean, "probe.txt"), "");
});

test("checkoutProblem names both shas first when HEAD moved, even with other problems", () => {
	const msg = checkoutProblem(
		before,
		{ ...clean, head: "def456", status: " M x", hasFile: true },
		"probe.txt",
	);
	assert.equal(msg, "HEAD moved from abc123 to def456");
});

test("checkoutProblem names the status text when the tree is dirty, before the file check", () => {
	const msg = checkoutProblem(
		before,
		{ ...clean, status: "?? stray.log", hasFile: true },
		"probe.txt",
	);
	assert.equal(msg, 'git status is not clean: "?? stray.log"');
});

test("checkoutProblem names the file when it exists in the checkout, before the worktree count", () => {
	const msg = checkoutProblem(
		before,
		{ ...clean, hasFile: true, worktrees: [] },
		"probe.txt",
	);
	assert.equal(msg, "probe.txt exists in the original checkout");
});

test("checkoutProblem names the expected and found worktree counts", () => {
	const msg = checkoutProblem(
		before,
		{ ...clean, worktrees: [{}, {}, {}, {}, {}] },
		"probe.txt",
	);
	assert.equal(msg, "expected 3 worktrees, found 5");
});

test("renderReport writes the title, start line, table rows, escaped details and notes", () => {
	const out = renderReport({
		version: "0.5.7",
		startedAt: "2026-12-02T10:00:00Z",
		steps: [
			{ name: "install", status: "pass", ms: 12345, detail: "ok" },
			{ name: "thread", status: "fail", ms: 800, detail: "a|b\r\nc\nd" },
			{ name: "upgrade", status: "skip", ms: 0, detail: "" },
		],
		notes: ["note one", "note two"],
	});
	assert.equal(
		out,
		[
			"# Release journey on Windows: PrismaLens 0.5.7",
			"",
			"Started 2026-12-02T10:00:00Z.",
			"",
			"| Result | Step | Time | Detail |",
			"| --- | --- | --- | --- |",
			"| PASS | install | 12.3s | ok |",
			"| FAIL | thread | 0.8s | a\\|b c d |",
			"| SKIP | upgrade | 0.0s |  |",
			"",
			"note one",
			"note two",
			"",
		].join("\n"),
	);
});

const tabsSnapshot = [
	'- tab "Starred" [ref=e98]',
	'- tab "OpenCode" [selected, ref=e99]',
	'- tab "Claude Code" [ref=e100]',
	'- button "Add agent" [ref=e95]',
	'- combobox "Model" [expanded=true, ref=e96]: Haiku 5.5',
].join("\n");

test("tabsOf returns every tab in order with its name, selected flag and @ref, ignoring buttons and comboboxes", () => {
	assert.deepStrictEqual(tabsOf(tabsSnapshot), [
		{ name: "Starred", selected: false, ref: "@e98" },
		{ name: "OpenCode", selected: true, ref: "@e99" },
		{ name: "Claude Code", selected: false, ref: "@e100" },
	]);
});

test("tabsOf marks only the tab whose attributes include selected, not one named selected", () => {
	assert.deepStrictEqual(
		tabsOf(
			['- tab "selected" [ref=e1]', '- tab "Other" [selected, ref=e2]'].join(
				"\n",
			),
		),
		[
			{ name: "selected", selected: false, ref: "@e1" },
			{ name: "Other", selected: true, ref: "@e2" },
		],
	);
});

test("tabsOf skips a tab line without a ref and ignores tab-like text inside other names", () => {
	assert.deepStrictEqual(
		tabsOf(
			[
				'- tab "No ref" [selected]',
				'- button "tab \\"Fake\\" [ref=e7]" [ref=e8]',
				'- paragraph "tab Plain [ref=e9]"',
				'- tab "Real" [ref=e10]',
			].join("\n"),
		),
		[{ name: "Real", selected: false, ref: "@e10" }],
	);
});

test("tabsOf keeps an escaped quote in a tab name verbatim", () => {
	assert.deepStrictEqual(tabsOf('- tab "Say \\"hi\\"" [selected, ref=e5]'), [
		{ name: 'Say \\"hi\\"', selected: true, ref: "@e5" },
	]);
});

test("tabsOf returns an empty array when the snapshot has no tabs", () => {
	assert.deepStrictEqual(
		tabsOf('- button "Add agent" [ref=e95]\n- link "Home" [ref=e1]'),
		[],
	);
	assert.deepStrictEqual(tabsOf(""), []);
});

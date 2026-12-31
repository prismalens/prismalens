// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkEncoding } from "./check-encoding.mjs";

const damage = (clean) =>
	new TextDecoder("windows-1252").decode(Buffer.from(clean));

const repos = [];
const git = (cwd, ...args) =>
	execFileSync(
		"git",
		[
			"-c",
			"core.autocrlf=false",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			...args,
		],
		{ cwd, encoding: "utf8" },
	).trim();

// Commits `before`, then `after`, over { path: string | Buffer | null } maps.
const run = async (before, after) => {
	const cwd = mkdtempSync(join(tmpdir(), "check-encoding-"));
	repos.push(cwd);
	git(cwd, "init", "-q");
	const commit = (files, message) => {
		for (const [path, body] of Object.entries(files)) {
			const full = join(cwd, path);
			if (body === null) {
				rmSync(full);
				continue;
			}
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, body);
		}
		git(cwd, "add", "-A");
		git(cwd, "commit", "-q", "--allow-empty", "-m", message);
		return git(cwd, "rev-parse", "HEAD");
	};
	const base = commit(before, "base");
	const head = commit(after, "head");
	return checkEncoding(base, head, cwd);
};

test.after(() => {
	for (const cwd of repos) rmSync(cwd, { recursive: true, force: true });
});

const cases = {
	ellipsis: "Connect to a server…",
	"curly quote": "“quoted” and it’s fine",
	arrow: "left → right",
	"section sign": "see § 4.2",
	cafe: "café",
	emoji: "ship it \u{1F680}",
	cyrillic: "Привет",
	japanese: "日本語",
};

for (const [name, clean] of Object.entries(cases)) {
	test(`flags an added line with double-encoded ${name}`, async () => {
		assert.deepEqual(
			await run(
				{ "a.md": "one\n" },
				{ "a.md": `one\n${damage(clean)}\nthree\n` },
			),
			["a.md:2"],
		);
	});
}

test("flags a changed file whose path contains spaces", async () => {
	assert.deepEqual(
		await run(
			{ "docs/with space.md": "one\n" },
			{ "docs/with space.md": `one\n${damage(cases.cafe)}\n` },
		),
		["docs/with space.md:2"],
	);
});

test("flags only the damaged lines of a newly added file", async () => {
	assert.deepEqual(
		await run(
			{ "keep.txt": "x\n" },
			{
				"new.txt": `ok\n${damage(cases.arrow)}\nok\n${damage(cases.cafe)}\n`,
			},
		),
		["new.txt:2", "new.txt:4"],
	);
});

test("passes valid multilingual text", async () => {
	const text = [
		"café über naïve",
		"日本語 Русский عربي",
		"Connect to a server… → § \u{1F680}",
	].join("\n");
	assert.deepEqual(
		await run({ "a.md": "one\n" }, { "a.md": `one\n${text}\n` }),
		[],
	);
});

test("passes an isolated Ã or â", async () => {
	assert.deepEqual(
		await run(
			{ "a.md": "one\n" },
			{ "a.md": "one\nA Ã alone\nan â alone\nÃ â\n" },
		),
		[],
	);
});

test("passes damage that already existed on an unchanged line", async () => {
	const damaged = `${damage(cases.ellipsis)}\n`;
	assert.deepEqual(
		await run({ "a.md": damaged }, { "a.md": `${damaged}clean line\n` }),
		[],
	);
});

test("passes a deleted line that carried damage", async () => {
	assert.deepEqual(
		await run(
			{ "a.md": `${damage(cases.cafe)}\nkeep\n` },
			{ "a.md": "keep\n" },
		),
		[],
	);
});

test("passes a deleted file that carried damage", async () => {
	assert.deepEqual(
		await run(
			{ "a.md": `${damage(cases.cafe)}\n`, "b.md": "keep\n" },
			{ "a.md": null },
		),
		[],
	);
});

test("passes a binary file containing damaged-looking bytes", async () => {
	const body = Buffer.concat([
		Buffer.from([0, 1, 2, 0]),
		Buffer.from(damage(cases.cafe), "utf8"),
		Buffer.from([0, 255, 0]),
	]);
	assert.deepEqual(await run({ "a.txt": "one\n" }, { "blob.bin": body }), []);
});

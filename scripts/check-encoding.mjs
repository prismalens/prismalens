// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

// A Windows-1252 or Latin-1 round trip turns UTF-8 continuation bytes into these characters.
const windows = new TextDecoder("windows-1252").decode(
	Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i),
);
const tail = `[${windows}\\x80-\\xbf]`;
// Ambiguous two-byte pairs outside Latin-1 need a second pair before we flag a line.
const damaged = new RegExp(
	`[\\xc2\\xc3]${tail}|(?:[\\xc4-\\xdf]${tail}){2}|[\\xe0-\\xef]${tail}{2}|[\\xf0-\\xf4]${tail}{3}`,
	"u",
);

/** @param {string} base @param {string} head @param {string} [cwd] */
export async function checkEncoding(base, head, cwd) {
	const git = spawn(
		"git",
		[
			"-c",
			"core.quotePath=false",
			"diff",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--unified=0",
			"--dst-prefix=b/",
			base,
			head,
			"--",
		],
		{ cwd, stdio: ["ignore", "pipe", "inherit"] },
	);
	const done = once(git, "close");
	const hits = [];
	let file = "";
	let line = 0;
	for await (const row of createInterface({
		input: git.stdout,
		crlfDelay: Infinity,
	})) {
		if (row.startsWith("diff --git ")) {
			file = "";
			line = 0;
		} else if (!line && row.startsWith("+++ ")) {
			file = row.slice(4).replace(/^b\//, "").replace(/\t$/, "");
		} else if (row.startsWith("@@ ")) {
			line = Number(row.match(/\+(\d+)/)?.[1]);
		} else if (file && line && row.startsWith("+")) {
			if (damaged.test(row)) hits.push(`${file}:${line}`);
			line++;
		}
	}
	const [code] = await done;
	if (code !== 0)
		throw new Error("Could not read the diff for the encoding check.");
	return hits;
}

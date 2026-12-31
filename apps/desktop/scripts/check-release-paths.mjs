#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Fail the desktop build when the unpacked app carries another platform's prebuild, or
 * (with --paths) an entry that passes MAX_PATH once extracted under a 100-character
 * folder such as C:\Users\<name>\Downloads\<zip name>\ (#673 w53: a missing
 * migration.sql). Its size and file count are reported with the change against the
 * --base values (scripts/artifact-sizes.json) and never block.
 *
 *   node scripts/check-release-paths.mjs --base-mb <n> --base-files <n> [--paths] [--prefix 100]
 */

import { lstatSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { delta, summarize } from "../../../scripts/lib/budget-verdict.mjs";

const MAX_PATH = 259; // 260 with the terminating NUL

const { values } = parseArgs({
	options: {
		paths: { type: "boolean", default: false },
		prefix: { type: "string", default: "100" },
		"base-files": { type: "string" },
		"base-mb": { type: "string" },
	},
});
const prefix = Number(values.prefix);
const baseMb = Number(values["base-mb"]);
const baseFiles = Number(values["base-files"]);

const release = resolve(
	fileURLToPath(new URL(".", import.meta.url)),
	"../release",
);
const dir = readdirSync(release).find(
	(d) => !d.startsWith(".") && statSync(join(release, d)).isDirectory(),
);
if (!dir) throw new Error(`no unpacked app under ${release}`);

const files = [];
let bytes = 0;
const walk = (d) => {
	for (const e of readdirSync(d, { withFileTypes: true })) {
		const p = join(d, e.name);
		if (e.isDirectory()) walk(p);
		else {
			files.push(relative(release, p).split(sep).join("\\"));
			bytes += lstatSync(p).size;
		}
	}
};
walk(join(release, dir));

const longest = files.reduce((a, b) => (b.length > a.length ? b : a), "");
console.log(
	`${dir}: ${files.length} files (reference ${baseFiles}), ${(bytes / 1e6).toFixed(6)} MB (reference ${baseMb}); longest entry ${longest.length} chars: ${longest}`,
);
const problems = [];
const summary = [];
if (files.length === 0 || bytes === 0)
	problems.push(`nothing to measure in ${dir}`);
const report = (measured, was, unit, what) => {
	if (!(Number.isFinite(was) && was > 0)) {
		problems.push(
			`no reference ${unit === "bytes" ? "mb" : "files"} for this platform`,
		);
		return;
	}
	const shown = `${what}, reference ${unit === "bytes" ? `${was / 1e6} MB` : was} (${delta(measured, was, unit)})`;
	summary.push(shown);
	console.log(measured > was ? `::warning::${shown}` : shown);
};
report(bytes, baseMb * 1e6, "bytes", `${(bytes / 1e6).toFixed(1)} MB unpacked`);
report(files.length, baseFiles, "files", `${files.length} files`);
summarize(summary);
// Only this platform's native prebuilds ship (#673 walk 4).
const own = [`${process.platform}-${process.arch}`];
if (process.platform === "linux") own.push(`linuxmusl-${process.arch}`);
for (const f of files) {
	const parts = f.split("\\");
	const at = parts.indexOf("prebuilds");
	const name = at >= 0 ? parts[at + 1] : undefined;
	if (name && !own.some((t) => name === t || name.startsWith(`${t}.`)))
		problems.push(`a prebuild for another platform ships: ${f}`);
}
if (values.paths) {
	const over = files.filter((f) => prefix + 1 + f.length > MAX_PATH);
	for (const f of over)
		problems.push(
			`${prefix + 1 + f.length} chars once extracted under a ${prefix}-char folder: ${f}`,
		);
}
if (problems.length) {
	for (const p of problems) console.error(`::error::${p}`);
	process.exit(1);
}
console.log("ok");

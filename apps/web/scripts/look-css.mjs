// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The stylesheet look rules Biome cannot see (GUIDELINES rule 14). Exit 0 clean, 1 findings,
// 2 a check could not run. Node, not shell: it runs on macOS's bash 3.2 and BSD tools too.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const files = (
	args.length
		? args.filter((f) => f.endsWith(".css"))
		: execFileSync("git", ["ls-files", "src/*.css"], {
				cwd: root,
				encoding: "utf8",
			}).split("\n")
).filter(Boolean);
const read = (f) => readFileSync(resolve(root, f), "utf8");

/** Every line matching `re`, as `file:line:text`. */
const search = (re) =>
	files.flatMap((f) =>
		read(f)
			.split(/\r?\n/)
			.flatMap((text, i) => (re.test(text) ? [`${f}:${i + 1}:${text}`] : [])),
	);

const RING = /inset\s+0\s+0\s+0\s+1px/;
const checks = [
	[
		"border as structure:",
		() =>
			search(/^\s*border(-(top|right|bottom|left))?\s*:/).filter(
				(hit) => !/:\s*(0|none)\s*;/.test(hit),
			),
	],
	["deleted token:", () => search(/raised-edge|hairline-strong/)],
	[
		"inset ring outside an elevation token:",
		() =>
			files.flatMap((f) => {
				const out = [];
				postcss.parse(read(f), { from: f }).walkDecls((d) => {
					if (d.prop.startsWith("--shadow-") || !RING.test(d.value)) return;
					out.push(`${f}:${d.source?.start?.line}: ${d.prop}: ${d.value}`);
				});
				return out;
			}),
	],
];

let fail = 0;
for (const [label, check] of checks) {
	let hits;
	try {
		hits = check();
	} catch (e) {
		// Fails closed: a check that cannot run is never read as a pass.
		process.stderr.write(`${e instanceof Error ? e.message : e}\n`);
		process.stderr.write(`${label} check could not run (exit 1)\n`);
		fail = 2;
		break;
	}
	if (hits.length) {
		process.stdout.write(`${label}\n${hits.join("\n")}\n\n`);
		fail = 1;
	}
}
// exitCode, not exit(): a pipe write is asynchronous on POSIX (Linux, macOS) and exit() cuts it off.
process.exitCode = fail;

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Reports what the first paint loads after `vite build`, beside the sizes entry-budget.json last
// recorded. No size fails. A measure the build did not give, or gave wrong, does: exit 1.
// - `initial`: every module script and preload in index.html, each once, gzipped;
// - `home`, `thread`, `diff`: what each page loads before its first content, from the build's
//   chunk graph (`first-paint-report.ts` writes dist/first-paint.json);
// - `registryShare`: the registry's own modules as a share of the shell chunk they load in;
// - `homeZod`, `threadZod`: zod's gzip bytes before that page's first content.
// `--write` records this build's sizes; `--budgets <json>` reads another file.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { delta, summarize } from "./entry-budget-verdict.mjs";

const dir = new URL("../dist/client/", import.meta.url);
const { values } = parseArgs({
	options: {
		budgets: { type: "string" },
		write: { type: "boolean", default: false },
	},
});
const recordFile =
	values.budgets ?? new URL("../entry-budget.json", import.meta.url);
const recorded = JSON.parse(readFileSync(recordFile, "utf8"));
const html = readFileSync(new URL("index.html", dir), "utf8");
const scripts = [
	...html.matchAll(
		/<script\b(?=[^>]*\btype="module")[^>]*\bsrc="\/(assets\/[^"]+\.js)"/g,
	),
].map((m) => m[1]);
if (!scripts.length)
	throw new Error(
		"dist/client/index.html has no entry script; run `pnpm build` first.",
	);
const preloads = [
	...html.matchAll(/modulepreload"[^>]* href="\/(assets\/[^"]+\.js)"/g),
].map((m) => m[1]);
const gz = (f) => gzipSync(readFileSync(new URL(f, dir))).length;
const report = JSON.parse(
	readFileSync(new URL("../dist/first-paint.json", import.meta.url), "utf8"),
);
const page = (name) => report.pages?.[name];
const measured = {
	initial: [...new Set([...scripts, ...preloads])].reduce(
		(n, f) => n + gz(f),
		0,
	),
	home: page("home")?.bytes,
	thread: page("thread")?.bytes,
	diff: page("diff")?.bytes,
	registryShare: report.registryShareOfShell,
	homeZod: page("home")?.zod,
	threadZod: page("thread")?.zod,
};

const bytes = (n) => Number.isSafeInteger(n) && n >= 0;
/** A page always loads something; what the registry or one library adds to it may be nothing. */
const VALID = {
	registryShare: (n) => Number.isFinite(n) && n >= 0 && n <= 1,
	homeZod: bytes,
	threadZod: bytes,
};
const valid = (k, n) => (VALID[k] ?? ((b) => bytes(b) && b > 0))(n);
const faults = Object.entries(measured)
	.filter(([k, n]) => !valid(k, n))
	.map(([k, n]) => `${k}: ${JSON.stringify(n) ?? "absent"} is no measurement`);
if (Array.isArray(report.missing)) faults.push(...report.missing);
else faults.push("missing: first-paint.json does not say its graph is whole");

const unit = (k) => (k === "registryShare" ? "of the shell" : "B gzip");
const summary = [];
for (const [k, n] of Object.entries(measured)) {
	if (!valid(k, n)) continue;
	const was = recorded[k];
	const change = valid(k, was)
		? `baseline ${was} (${delta(n, was, k === "registryShare" ? "share" : "bytes")})`
		: "no baseline";
	summary.push(`${k}: ${n} ${unit(k)}, ${change}`);
}
console.log(summary.join("\n"));
for (const f of faults) console.log(`NOT MEASURED ${f}`);
summarize([...summary, ...faults.map((f) => `NOT MEASURED ${f}`)]);
if (faults.length) process.exitCode = 1;
else if (values.write) {
	writeFileSync(
		recordFile,
		`${JSON.stringify({ ...recorded, ...measured }, null, "\t")}\n`,
	);
	console.log("recorded this build's sizes");
}

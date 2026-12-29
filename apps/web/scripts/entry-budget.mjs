// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The first-paint budget (#1125, #1101 category 12), against entry-budget.json after `vite build`:
// - `initial`: every module script and preload in index.html, each once, gzipped;
// - `home`, `thread`, `diff`: what each page loads before its first content, from the build's
//   chunk graph (`first-paint-report.ts` writes dist/first-paint.json);
// - `registryShare`: the registry's own modules as a share of the shell chunk they load in;
// - `homeZod`, `threadZod`: zod's gzip bytes before that page's first content: 0, so no runtime
//   schema loads before a first paint; a thread's schemas load beside it (lib/thread-schemas.ts).
// - `forbidden`: modules no first paint may load (`NOT_AT_FIRST_PAINT` in first-paint-report.ts).
// A ceiling blocks PRs and releases; a baseline only warns with the change (#1353).
// `--write` lowers a baseline to a smaller measure and never moves a ceiling.
// `--budgets <json>` reads another budget file.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { delta, summarize, verdict } from "./entry-budget-verdict.mjs";

const dir = new URL("../dist/client/", import.meta.url);
const { values } = parseArgs({
	options: {
		budgets: { type: "string" },
		write: { type: "boolean", default: false },
	},
});
const budgetFile =
	values.budgets ?? new URL("../entry-budget.json", import.meta.url);
const budget = JSON.parse(readFileSync(budgetFile, "utf8"));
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
const measured = {
	initial: [...new Set([...scripts, ...preloads])].reduce(
		(n, f) => n + gz(f),
		0,
	),
	home: report.pages.home.bytes,
	thread: report.pages.thread.bytes,
	diff: report.pages.diff.bytes,
	registryShare: report.registryShareOfShell,
	homeZod: report.pages.home.zod,
	threadZod: report.pages.thread.zod,
};
const PAGE_FIX =
	"move what the page does not show at first paint behind a lazy part (lib/lazy.tsx) or a dynamic import";
const FIX = {
	initial:
		"move a preloaded chunk's code behind a lazy route or a dynamic import",
	home: PAGE_FIX,
	thread: PAGE_FIX,
	diff: PAGE_FIX,
	homeZod:
		"import the value from its zod-free `*-values.ts` module in @prismalens/wire, or load the schema with the route that validates with it (#1130)",
	threadZod:
		"import the value from its zod-free `*-values.ts` module in @prismalens/wire, or load the schema with the route that validates with it (#1130)",
	registryShare:
		"switch heavy `run` handlers to a lazy loader (`run: (c) => import(...).then(...)`); L8 keeps feature code out",
};
const unit = (k) => (k === "registryShare" ? "of the shell" : "B gzip");
let over = 0;
const summary = [];
const from = values.budgets ? ` --budgets "${values.budgets}"` : "";
for (const [k, n] of Object.entries(measured)) {
	const ceiling = budget[k];
	const baseline = budget.baseline?.[k] ?? ceiling;
	const state = verdict(n, ceiling, baseline);
	const change = delta(n, baseline, k === "registryShare" ? "share" : "bytes");
	const line = `${k}: ${n} ${unit(k)}, ceiling ${ceiling}, baseline ${baseline} (${change})`;
	summary.push(line);
	if (state === "over") {
		over++;
		console.log(`OVER ${line}. Fix: ${FIX[k]}.`);
	} else if (state === "warn") console.log(`::warning::${line}`);
	else console.log(`ok   ${line}`);
	if (n < baseline && !values.write)
		console.log(
			`     below the baseline: lower it with \`pnpm --filter @prismalens/frontend entry:budget${from} --write\``,
		);
}
summarize(summary);
for (const line of report.forbidden) {
	over++;
	console.log(
		`OVER first paint loads ${line}. Fix: import it from the lazy part that renders it, not from the shell or a page's first content.`,
	);
}
if (values.write) {
	let lowered = 0;
	for (const [k, n] of Object.entries(measured)) {
		const was = budget.baseline?.[k] ?? budget[k];
		if (n < was) {
			console.log(`lowered ${k} baseline: ${was} -> ${n}`);
			budget.baseline = { ...budget.baseline, [k]: n };
			lowered++;
		}
	}
	if (lowered)
		writeFileSync(budgetFile, `${JSON.stringify(budget, null, "\t")}\n`);
}
process.exitCode = over ? 1 : 0;

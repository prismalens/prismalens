// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import committed from "./entry-budget.json";

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const SCRIPT_TEXT = "console.log(1);";
const INITIAL = gzipSync(Buffer.from(SCRIPT_TEXT)).length;
const MEASURED = {
	initial: INITIAL,
	home: 2000,
	thread: 3000,
	diff: 4000,
	registryShare: 0,
	homeZod: 0,
	threadZod: 0,
};

/** The script reads `../dist` beside its own folder, so it runs from a copy over a fake build. */
function build(
	budget: object,
	html = '<script type="module" src="/assets/entry.js"></script>',
) {
	const root = mkdtempSync(join(tmpdir(), "pl-entry-budget-"));
	made.push(root);
	const frontend = join(root, "apps", "web");
	const scripts = join(frontend, "scripts");
	const assets = join(frontend, "dist", "client", "assets");
	for (const dir of [scripts, assets, join(root, "scripts", "lib")])
		mkdirSync(dir, { recursive: true });
	for (const name of ["entry-budget.mjs", "entry-budget-verdict.mjs"])
		copyFileSync(here(`./scripts/${name}`), join(scripts, name));
	copyFileSync(
		here("../../scripts/lib/budget-verdict.mjs"),
		join(root, "scripts", "lib", "budget-verdict.mjs"),
	);
	writeFileSync(join(assets, "entry.js"), SCRIPT_TEXT);
	writeFileSync(join(frontend, "dist", "client", "index.html"), html);
	writeFileSync(
		join(frontend, "dist", "first-paint.json"),
		JSON.stringify({
			pages: {
				home: { bytes: 2000, zod: 0 },
				thread: { bytes: 3000, zod: 0 },
				diff: { bytes: 4000 },
			},
			registryShareOfShell: 0,
			forbidden: [],
		}),
	);
	const file = join(root, "budgets.json");
	writeFileSync(file, JSON.stringify(budget));
	const summary = join(root, "summary.md");
	writeFileSync(summary, "");
	return {
		run(...flags: string[]) {
			const r = spawnSync(
				process.execPath,
				[join(scripts, "entry-budget.mjs"), "--budgets", file, ...flags],
				{
					encoding: "utf8",
					env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
				},
			);
			return { status: r.status, out: r.stdout.trimEnd().split(/\r?\n/) };
		},
		file,
		assets,
		budget: () => JSON.parse(readFileSync(file, "utf8")),
		summary: () => readFileSync(summary, "utf8").trimEnd().split("\n"),
	};
}

const ceilings = { ...MEASURED, home: 2500 };
const HOME = (ceiling: number, baseline: number, change: string) =>
	`home: 2000 B gzip, ceiling ${ceiling}, baseline ${baseline} (${change} vs baseline)`;
const HINT = (file: string) =>
	`     below the baseline: lower it with \`pnpm --filter @prismalens/frontend entry:budget --budgets "${file}" --write\``;

describe("entry-budget.mjs", () => {
	it("warns with the change above a baseline, exits 0 and writes every line to the job summary", () => {
		const b = build({ ...ceilings, baseline: { ...MEASURED, home: 1990 } });
		const r = b.run();
		expect(r.status).toBe(0);
		expect(r.out[1]).toBe(`::warning::${HOME(2500, 1990, "+10 B")}`);
		expect(b.summary()).toHaveLength(7);
		expect(b.summary()[1]).toBe(`- ${HOME(2500, 1990, "+10 B")}`);
	});

	it("counts every startup module script and preload, each once", () => {
		const script = (name: string) =>
			`<script type="module" crossorigin src="/assets/${name}.js"></script>`;
		const preload = (name: string) =>
			`<link rel="modulepreload" crossorigin href="/assets/${name}.js">`;
		const b = build(
			{ ...ceilings, initial: INITIAL * 3 },
			script("entry") +
				script("second") +
				preload("entry") +
				preload("preloaded"),
		);
		for (const name of ["second.js", "preloaded.js"])
			writeFileSync(join(b.assets, name), SCRIPT_TEXT);
		const r = b.run();
		expect([r.status, r.out[0]]).toEqual([
			0,
			`ok   initial: ${INITIAL * 3} B gzip, ceiling ${INITIAL * 3}, baseline ${INITIAL * 3} (+0 B vs baseline)`,
		]);
	});

	it("exits 1 one byte past a ceiling", () => {
		const r = build({ ...MEASURED, home: 1999 }).run();
		expect(r.status).toBe(1);
		expect(r.out[1]).toBe(
			`OVER ${HOME(1999, 1999, "+1 B")}. Fix: move what the page does not show at first paint behind a lazy part (lib/lazy.tsx) or a dynamic import.`,
		);
	});

	it("says how to lower a baseline the measure is below", () => {
		const b = build({ ...ceilings, baseline: { ...MEASURED, home: 2100 } });
		const r = b.run();
		expect(r.status).toBe(0);
		expect(r.out.slice(1, 3)).toEqual([
			`ok   ${HOME(2500, 2100, "-100 B")}`,
			HINT(b.file),
		]);
	});

	it("--write lowers a baseline to the measure and leaves the ceilings", () => {
		const b = build({ ...ceilings, baseline: { ...MEASURED, home: 2100 } });
		expect(b.run("--write").out.at(-1)).toBe(
			"lowered home baseline: 2100 -> 2000",
		);
		expect(b.budget()).toEqual({ ...ceilings, baseline: MEASURED });
	});

	it("--write never raises a baseline", () => {
		const budget = { ...ceilings, baseline: { ...MEASURED, home: 1990 } };
		const b = build(budget);
		expect(b.run("--write").status).toBe(0);
		expect(b.budget()).toEqual(budget);
	});
});

describe("the committed first-paint ceilings", () => {
	it("are the operator's numbers", () => {
		const { initial, home, thread, diff } = committed;
		expect({ initial, home, thread, diff }).toEqual({
			initial: 315000,
			home: 315000,
			thread: 470000,
			diff: 480000,
		});
		expect([
			committed.registryShare,
			committed.homeZod,
			committed.threadZod,
		]).toEqual([0, 0, 0]);
	});
});

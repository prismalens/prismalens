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

const REPORT = {
	pages: {
		home: { bytes: 2000, files: 3, zod: 0 },
		thread: { bytes: 3000, files: 3, zod: 0 },
		diff: { bytes: 4000, files: 4, zod: 0 },
	} as Record<string, Record<string, unknown>>,
	registryShareOfShell: 0 as unknown,
	missing: [] as unknown,
};
type Report = typeof REPORT;

/** The script reads `../dist` beside its own folder, so it runs from a copy over a fake build. */
function build(
	recorded: object,
	first: (report: Report) => unknown = (r) => r,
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
		JSON.stringify(first(structuredClone(REPORT))),
	);
	const file = join(root, "budgets.json");
	writeFileSync(file, JSON.stringify(recorded));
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
		recorded: () => JSON.parse(readFileSync(file, "utf8")),
		summary: () => readFileSync(summary, "utf8").trimEnd().split("\n"),
	};
}

/** A run over a build whose first-paint.json gives the thread page these bytes. */
const threadBytes = (bytes: unknown, recorded: object = MEASURED) =>
	build(recorded, (r) => {
		r.pages.thread = { ...r.pages.thread, bytes };
		return r;
	});

describe("entry-budget.mjs", () => {
	it("prints every measure with its change, passes, and writes the same lines to the job summary", () => {
		const b = build({ ...MEASURED, home: 1990 });
		const r = b.run();
		expect(r).toEqual({
			status: 0,
			out: [
				`initial: ${INITIAL} B gzip, baseline ${INITIAL} (+0 B vs baseline)`,
				"home: 2000 B gzip, baseline 1990 (+10 B vs baseline)",
				"thread: 3000 B gzip, baseline 3000 (+0 B vs baseline)",
				"diff: 4000 B gzip, baseline 4000 (+0 B vs baseline)",
				"registryShare: 0 of the shell, baseline 0 (+0 vs baseline)",
				"homeZod: 0 B gzip, baseline 0 (+0 B vs baseline)",
				"threadZod: 0 B gzip, baseline 0 (+0 B vs baseline)",
			],
		});
		expect(b.summary()).toEqual(r.out.map((l) => `- ${l}`));
	});

	it("passes any growth in bytes, registry share or one library, and says how much", () => {
		const r = build(MEASURED, (report) => {
			report.pages.thread = { bytes: 900_000, files: 9, zod: 70_000 };
			report.registryShareOfShell = 0.4;
			return report;
		}).run();
		expect(r.status).toBe(0);
		expect([r.out[2], r.out[4], r.out[6]]).toEqual([
			"thread: 900000 B gzip, baseline 3000 (+897.0 KB vs baseline)",
			"registryShare: 0.4 of the shell, baseline 0 (+0.4 vs baseline)",
			"threadZod: 70000 B gzip, baseline 0 (+70.0 KB vs baseline)",
		]);
	});

	it("counts every startup module script and preload, each once", () => {
		const script = (name: string) =>
			`<script type="module" crossorigin src="/assets/${name}.js"></script>`;
		const preload = (name: string) =>
			`<link rel="modulepreload" crossorigin href="/assets/${name}.js">`;
		const b = build(
			MEASURED,
			undefined,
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
			`initial: ${INITIAL * 3} B gzip, baseline ${INITIAL} (+${INITIAL * 2} B vs baseline)`,
		]);
	});

	it.each([
		["absent", undefined, "absent"],
		["null", null, "null"],
		["negative", -1, "-1"],
		["zero", 0, "0"],
		["text", "3000", '"3000"'],
		["a fraction", 1.5, "1.5"],
	])("fails page bytes that are %s, and reports the other measures", (_name, bytes, shown) => {
		const r = threadBytes(bytes).run();
		expect(r.status).toBe(1);
		expect(r.out).toHaveLength(7);
		expect(r.out.filter((l) => l.startsWith("thread:"))).toEqual([]);
		expect(r.out.at(-1)).toBe(
			`NOT MEASURED thread: ${shown} is no measurement`,
		);
	});

	it("fails a page, a share and a library's bytes that the build did not give", () => {
		const r = build(MEASURED, ({ pages, missing }) => ({
			pages: { home: { bytes: 2000 }, thread: pages.thread },
			registryShareOfShell: 1.2,
			missing,
		})).run();
		expect(r.status).toBe(1);
		expect(r.out.filter((l) => l.startsWith("NOT MEASURED"))).toEqual([
			"NOT MEASURED diff: absent is no measurement",
			"NOT MEASURED registryShare: 1.2 is no measurement",
			"NOT MEASURED homeZod: absent is no measurement",
		]);
	});

	it("fails a graph with a hole, and one that does not say whether it has any", () => {
		const hole = build(MEASURED, (r) => ({
			...r,
			missing: ["home: gone.js is not in the build"],
		})).run();
		expect([hole.status, hole.out.at(-1)]).toEqual([
			1,
			"NOT MEASURED home: gone.js is not in the build",
		]);
		const silent = build(MEASURED, (r) => ({ ...r, missing: undefined })).run();
		expect([silent.status, silent.out.at(-1)]).toEqual([
			1,
			"NOT MEASURED missing: first-paint.json does not say its graph is whole",
		]);
	});

	it("says a measure has no baseline rather than a change from nothing", () => {
		const { thread: _gone, ...rest } = MEASURED;
		const r = build(rest).run();
		expect([r.status, r.out[2]]).toEqual([
			0,
			"thread: 3000 B gzip, no baseline",
		]);
	});

	it("--write records the build's sizes, up or down, and nothing from a build it could not measure", () => {
		const b = build({ "//": "why", ...MEASURED, home: 1990, diff: 9000 });
		expect(b.run("--write").status).toBe(0);
		expect(b.recorded()).toEqual({ "//": "why", ...MEASURED });
		const broken = threadBytes(null, { ...MEASURED, home: 1990 });
		expect(broken.run("--write").status).toBe(1);
		expect(broken.recorded()).toEqual({ ...MEASURED, home: 1990 });
	});
});

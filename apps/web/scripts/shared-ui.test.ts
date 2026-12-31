// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type Hits, hitsIn, judge, KINDS, measure } from "./shared-ui.ts";

const file = "src/components/x/X.tsx";
const lines = (body: string, at = file) =>
	Object.fromEntries(hitsIn(at, `export const X = () => (\n${body}\n);`));

describe("hitsIn", () => {
	it.each([
		["raw-button", "<button type='button'>a</button>"],
		["raw-key", "<kbd>K</kbd>"],
		["raw-input", "<input type='text' />"],
		["raw-input", "<textarea />"],
		["raw-alert", '<p role="alert">a</p>'],
		["raw-alert", '<p role={bad ? "alert" : undefined}>a</p>'],
		["raw-pre", "<pre>a</pre>"],
		["raw-tooltip", '<span title="a" />'],
		["raw-spin", '<Icon className="size-3 animate-spin" />'],
		["raw-spin", '<Icon className={cn("size-3", on && "motion-safe:animate-spin")} />'],
		["raw-spin", "<Icon className={`${size} animate-spin`} />"],
	])("counts one %s, with its line, in %s", (kind, body) => {
		expect(lines(body)).toEqual({ [kind]: [2] });
	});

	it("counts a title that follows an arrow function on another line", () => {
		expect(lines("<span\n\tonClick={() => go()}\n\ttitle={\n\t\tname\n\t}\n/>")).toEqual({
			"raw-tooltip": [4],
		});
	});

	it.each([
		["a shared component", '<Button title="a"><Input /><Textarea /></Button>'],
		["a file picker, which has no shared control", '<input type="file" />'],
		["a hidden field", '<input type="hidden" />'],
		["a frame's title, which is its name", '<iframe title="Page" />'],
		["another role", '<p role="status">a</p>'],
		["a selector that names the role", `<Box find={'[role="alert"]'} />`],
		["a commented-out tag", "<Box>{/* <button>a</button> */}</Box>"],
	])("counts nothing for %s", (_, body) => {
		expect(lines(body)).toEqual({});
	});

	it("skips the file that owns a kind, for that kind only", () => {
		const body = '<p role="alert"><kbd>K</kbd></p>';
		expect(lines(body, "src/components/shared/MutationError.tsx")).toEqual({
			"raw-key": [2],
		});
	});
});

const stored = (rows: Record<string, number>) => new Map(Object.entries(rows));
const actual = (rows: Record<string, number[]>): Hits => new Map(Object.entries(rows));
const known = new Set(Object.keys(KINDS));

describe("judge", () => {
	it("fails a new raw element in a new file and in a listed one, naming the lines and the shared component", () => {
		const was = stored({ "a.tsx\traw-key": 1 });
		const { errors, fell } = judge({
			stored: was,
			actual: actual({ "a.tsx\traw-key": [3, 9], "b.tsx\traw-button": [5] }),
			base: { rows: was, known },
		});
		expect(errors).toEqual([
			"a.tsx: raw-key rose from 1 to 2 (lines 3, 9). Use <Keys> from components/shared/Hint.",
			"b.tsx: raw-button rose from 0 to 1 (line 5). Use <Button> from components/ui/button, kit/ActionButton for a registered action, or shared/Press for a row or chip with its own look.",
		]);
		expect(fell).toBe(0);
	});

	it("passes when a count falls or its file is gone, and says how many rows fell", () => {
		const was = stored({ "a.tsx\traw-button": 3, "gone.tsx\traw-pre": 1, "same.tsx\traw-pre": 1 });
		expect(
			judge({
				stored: was,
				actual: actual({ "a.tsx\traw-button": [1], "same.tsx\traw-pre": [2] }),
				base: { rows: was, known },
			}),
		).toEqual({ errors: [], fell: 2 });
	});

	it("lets a stored count move to another file while the kind's total holds", () => {
		expect(
			judge({
				stored: stored({ "new.tsx\traw-button": 2 }),
				actual: actual({ "new.tsx\traw-button": [1, 2] }),
				base: { rows: stored({ "old.tsx\traw-button": 2 }), known },
			}),
		).toEqual({ errors: [], fell: 0 });
	});

	it("fails a stored total raised by hand, though every file matches its row", () => {
		expect(
			judge({
				stored: stored({ "a.tsx\traw-button": 3 }),
				actual: actual({ "a.tsx\traw-button": [1, 2, 3] }),
				base: { rows: stored({ "a.tsx\traw-button": 2 }), known },
			}).errors,
		).toEqual([
			"shared-ui.ratchet.tsv: raw-button rose from 2 to 3 in all, against main. A stored count only falls.",
		]);
	});

	it("accepts the first rows of a kind main does not count yet, but not of one main brought to zero", () => {
		const rows = stored({ "a.tsx\traw-key": 1 });
		const now = actual({ "a.tsx\traw-key": [1] });
		const at = (kinds: string[]) =>
			judge({ stored: rows, actual: now, base: { rows: stored({}), known: new Set(kinds) } }).errors;
		expect(at([])).toEqual([]);
		expect(at(["raw-key"])).toEqual([
			"shared-ui.ratchet.tsv: raw-key rose from 0 to 1 in all, against main. A stored count only falls.",
		]);
	});
});

describe("measure", () => {
	function app(files: Record<string, string>): string {
		const root = mkdtempSync(join(tmpdir(), "shared-ui-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		execFileSync("git", ["init", "-q"], { cwd: root });
		for (const [f, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, f)), { recursive: true });
			writeFileSync(join(root, f), text);
		}
		return root;
	}
	const raw = "export const X = () => (\n<button type='button'>a</button>\n);";

	it("finds a raw button in a new app file, and none in a test, a generated file or components/ui", () => {
		const root = app({
			"src/components/x/X.tsx": raw,
			"src/components/x/X.test.tsx": raw,
			"src/registry/x.gen.tsx": raw,
			"src/components/ui/button.tsx": raw,
			"e2e/x.tsx": raw,
		});
		expect([...measure(root)]).toEqual([
			["src/components/x/X.tsx\traw-button", [2]],
		]);
	});

	it("throws when the app's folder holds no source file", () => {
		const root = app({ "README.md": "" });
		expect(() => measure(root)).toThrow(
			`No .ts or .tsx file under ${root}/src.`,
		);
	});
});

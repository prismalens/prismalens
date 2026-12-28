// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "./git.ts";
import type { Config } from "./index.ts";
import { labelCheck, sharedOrigins } from "./label-run.ts";

let repo = "";
const run = (...args: string[]) => git(args, { cwd: repo }).trim();
const commit = (rel: string, text: string) => {
	mkdirSync(join(repo, rel, ".."), { recursive: true });
	writeFileSync(join(repo, rel), text);
	run("add", "-A");
	run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", rel);
	return run("rev-parse", "HEAD");
};

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "registry-label-"));
	run("init", "-q");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** A host like the providers package: protected paths and no ratchet. */
const host = (): Config => ({
	root: join(repo, "pkg"),
	src: "src",
	kinds: "src/kinds",
	out: "src",
	protected: ["pkg/src/kinds/"],
});

describe("label-check", () => {
	it("passes a host with no ratchet when the PR touches nothing protected", () => {
		const base = commit("pkg/README.md", "one\n");
		const head = commit("pkg/src/a.ts", "export {};\n");
		const cfg = host();
		expect(labelCheck(cfg, base, head, "")).toEqual([]);
	});

	it("still asks for the label when such a host's PR touches a protected path", () => {
		const base = commit("pkg/README.md", "one\n");
		const head = commit("pkg/src/kinds/k.ts", "export {};\n");
		const cfg = host();
		expect(labelCheck(cfg, base, head, "")).toEqual([
			'pkg/src/kinds/k.ts is a registry guard path. Fix: undo it, or ask the operator to add the "registry-approved" label.',
		]);
	});

	it("waives a protected path with the label and says nothing else", () => {
		const base = commit("pkg/README.md", "one\n");
		const head = commit("pkg/src/kinds/k.ts", "export {};\n");
		expect(labelCheck(host(), base, head, "registry-approved")).toEqual([]);
	});

	it("takes the label from a comma list beside others", () => {
		const base = commit("pkg/README.md", "one\n");
		const head = commit("pkg/src/kinds/k.ts", "export {};\n");
		expect(labelCheck(host(), base, head, "bug, registry-approved")).toEqual([]);
	});

	describe("a host with a ratchet and a budget file", () => {
		const hostWith = (): Config => ({
			...host(),
			ratchet: "registry.ratchet.tsv",
			budgets: ["pkg/budget.json"],
		});
		const rows = (...r: string[]) => `# header\n${r.join("\n")}\n`;

		it("fails a raised ratchet count and a raised budget in the code even with the label", () => {
			commit("pkg/registry.ratchet.tsv", rows("a.ts\tL3\t2"));
			commit("pkg/budget.json", JSON.stringify({ bytes: 100 }));
			const base = run("rev-parse", "HEAD");
			commit("pkg/registry.ratchet.tsv", rows("a.ts\tL3\t3"));
			const head = commit("pkg/budget.json", JSON.stringify({ bytes: 101 }));
			const cfg = hostWith();
			const expected = [
				"a.ts L3 rose from 2 to 3 in pkg/registry.ratchet.tsv. Fix it in the code; the count only falls.",
				"bytes rose from 100 to 101 in pkg/budget.json. Fix it in the code; the count only falls.",
			];
			expect(labelCheck(cfg, base, head, "")).toEqual(expected);
			expect(labelCheck(cfg, base, head, "registry-approved")).toEqual(expected);
		});

		it("passes a test file's raised T row with no label", () => {
			commit("pkg/registry.ratchet.tsv", rows("a.ts\tL3\t2"));
			const base = run("rev-parse", "HEAD");
			const head = commit(
				"pkg/registry.ratchet.tsv",
				rows("a.ts\tL3\t2", "src/a.test.ts\tT2\t7"),
			);
			expect(labelCheck(hostWith(), base, head, "")).toEqual([]);
		});
	});
});

describe("label-check on a moved host", () => {
	const TSV = "a.ts\tL3\t2\nb.ts\tas-never\t1\n";
	const moved = (movedFrom?: string): Config => ({
		root: join(repo, "new"),
		src: "src",
		kinds: "src/kinds",
		out: "src",
		ratchet: "r.tsv",
		budgets: ["new/b.json"],
		movedFrom,
	});
	const seed = () => {
		commit("old/r.tsv", TSV);
		return commit("old/b.json", '{ "bytes": 10 }\n');
	};
	const move = (tsv: string, budget: string) => {
		mkdirSync(join(repo, "new"), { recursive: true });
		run("mv", "old/r.tsv", "new/r.tsv");
		run("mv", "old/b.json", "new/b.json");
		writeFileSync(join(repo, "new/r.tsv"), tsv);
		writeFileSync(join(repo, "new/b.json"), budget);
		run("add", "-A");
		run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "move");
		return run("rev-parse", "HEAD");
	};
	const fix = (p: string) => `${p}. Fix it in the code; the count only falls.`;

	it("compares each row and budget of a moved file with its old path", () => {
		const base = seed();
		const head = move(TSV, '{ "bytes": 10 }\n');
		expect(labelCheck(moved("old"), base, head, "")).toEqual([]);
	});

	it("fails a raised count, a new row and a raised budget inside a moved file", () => {
		const base = seed();
		const head = move("a.ts\tL3\t3\nb.ts\tas-never\t1\nc.ts\tL5\t1\n", '{ "bytes": 11 }\n');
		expect(labelCheck(moved("old"), base, head, "registry-approved")).toEqual([
			fix("a.ts L3 rose from 2 to 3 in new/r.tsv"),
			fix("c.ts L5 rose from 0 to 1 in new/r.tsv"),
			fix("bytes rose from 10 to 11 in new/b.json"),
		]);
	});

	it.each([
		["names no old folder", undefined],
		["names an old folder without the file", "elsewhere"],
	])("counts every row as new when the host %s", (_, from) => {
		const base = seed();
		const head = move(TSV, '{ "bytes": 10 }\n');
		expect(labelCheck(moved(from), base, head, "")).toEqual([
			"bytes is a new budget in new/b.json. Fix: undo it.",
			fix("a.ts L3 rose from 0 to 2 in new/r.tsv"),
			fix("b.ts as-never rose from 0 to 1 in new/r.tsv"),
		]);
	});

	it("counts a copy as new: the old file must be gone", () => {
		const base = seed();
		commit("new/r.tsv", TSV);
		const head = commit("new/b.json", '{ "bytes": 10 }\n');
		expect(labelCheck(moved("old"), base, head, "")).toEqual([
			"bytes is a new budget in new/b.json. Fix: undo it.",
			fix("a.ts L3 rose from 0 to 2 in new/r.tsv"),
			fix("b.ts as-never rose from 0 to 1 in new/r.tsv"),
		]);
	});

	it("reads one old file only, so the rows of a second one merged in count as new", () => {
		seed();
		const base = commit("other/r.tsv", "z.ts\tL3\t4\n");
		run("rm", "-q", "other/r.tsv");
		const head = move(`${TSV}z.ts\tL3\t4\n`, '{ "bytes": 10 }\n');
		expect(labelCheck(moved("old"), base, head, "")).toEqual([
			fix("z.ts L3 rose from 0 to 4 in new/r.tsv"),
		]);
	});

	it("refuses two hosts split from one old folder", () => {
		expect(sharedOrigins([moved("old"), moved("old")])).toEqual([
			"two registry hosts say they moved from old. Fix: one host per old folder.",
		]);
		expect(sharedOrigins([moved("old"), moved("other")])).toEqual([]);
	});
});

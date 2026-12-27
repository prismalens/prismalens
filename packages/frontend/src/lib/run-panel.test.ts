// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	changeNote,
	fileFromParam,
	fileParam,
	panelSearch,
	panelTab,
	splitPatch,
} from "./run-panel";

const SHA = "a".repeat(40);
const B = "b".repeat(40);

const single: RunWorkspace = {
	layout: "single",
	cwd: "/w/pl-1",
	repos: [
		{
			name: "repo",
			dir: "/w/pl-1",
			sourceKind: "folder",
			url: "/src/checkout",
			subPath: null,
			connectionId: null,
			head: SHA,
			branch: "main",
		},
	],
};

const multi: RunWorkspace = {
	layout: "multi",
	cwd: "/w/pl-2",
	repos: [
		{ ...(single.repos[0] as RunWorkspace["repos"][number]), name: "api", dir: "/w/pl-2/api" },
		{
			...(single.repos[0] as RunWorkspace["repos"][number]),
			name: "web",
			dir: "/w/pl-2/web",
			head: B,
		},
	],
};

describe("fileParam / fileFromParam", () => {
	it("round-trips a file with its cited range, including a name with no extension", () => {
		for (const f of [
			{ repo: "repo", path: "src/payments/client.ts", line: 41, end: 44 },
			{ repo: "repo", path: "Dockerfile", line: null, end: null },
		]) {
			expect(fileFromParam(fileParam(f), single)).toEqual(f);
		}
	});

	it("names a file in the second of several repositories", () => {
		expect(fileFromParam("web:src/app.ts", multi)).toEqual({
			repo: "web",
			path: "src/app.ts",
			line: null,
			end: null,
		});
	});

	it("names a file of a folder with no repository", () => {
		const plain: RunWorkspace = { layout: "folder", cwd: "/w/notes", repos: [] };
		expect(fileFromParam(".:todo.md#L3", plain)).toEqual({
			repo: ".",
			path: "todo.md",
			line: 3,
			end: 3,
		});
	});

	it.each(["nope:src/a.ts", "repo:../etc/passwd", "repo:/etc/passwd", "repo:", "plain"])(
		"refuses %j",
		(p) => {
			expect(fileFromParam(p, single)).toBeNull();
		},
	);
});

describe("panelTab", () => {
	it("accepts the six tabs and nothing else", () => {
		for (const t of [
			"summary",
			"files",
			"changes",
			"steps",
			"context",
			"browser",
		])
			expect(panelTab(t)).toBe(t);
		expect(panelTab("evidence")).toBeUndefined();
		expect(panelTab(3)).toBeUndefined();
	});
});

describe("splitPatch", () => {
	it("splits a multi-file patch at each file header and names each file", () => {
		const patch = [
			"diff --git a/a.ts b/a.ts",
			"index 1..2 100644",
			"--- a/a.ts",
			"+++ b/a.ts",
			"@@ -1 +1 @@",
			"-x",
			"+y",
			"diff --git a/old.ts b/new.ts",
			"similarity index 90%",
			"rename from old.ts",
			"rename to new.ts",
			"",
		].join("\n");
		const files = splitPatch(patch);
		expect(files.map((f) => [f.path, f.oldPath])).toEqual([
			["a.ts", null],
			["new.ts", "old.ts"],
		]);
		expect(files[0]?.text.startsWith("diff --git a/a.ts b/a.ts")).toBe(true);
		expect(files[0]?.text).toContain("+y");
		expect(files[1]?.text).not.toContain("+y");
	});

	it("keeps a file that became a symlink as one entry, deletion and creation together", () => {
		const patch = [
			"diff --git a/start.sh b/start.sh",
			"deleted file mode 100755",
			"--- a/start.sh",
			"+++ /dev/null",
			"@@ -1 +0,0 @@",
			"-echo hi",
			"diff --git a/start.sh b/start.sh",
			"new file mode 120000",
			"--- /dev/null",
			"+++ b/start.sh",
			"@@ -0,0 +1 @@",
			"+bin/start",
			"",
		].join("\n");
		const files = splitPatch(patch);
		expect(files).toHaveLength(1);
		expect(files[0]?.text).toContain("-echo hi");
		expect(files[0]?.text).toContain("+bin/start");
	});
});

describe("changeNote", () => {
	const patch = (...lines: string[]) => `${lines.join("\n")}\n`;
	it("names a change that has no lines to draw", () => {
		expect(
			changeNote(
				patch("diff --git a/run.sh b/run.sh", "old mode 100755", "new mode 100644"),
			),
		).toBe("Mode changed from 100755 to 100644.");
		expect(
			changeNote(
				patch(
					"diff --git a/logo.png b/logo.png",
					"index 1..2 100644",
					"Binary files a/logo.png and b/logo.png differ",
				),
			),
		).toBe("Binary file changed.");
		expect(
			changeNote(
				patch(
					"diff --git a/vendor/x b/vendor/x",
					"--- a/vendor/x",
					"+++ b/vendor/x",
					"@@ -1 +1 @@",
					"-Subproject commit a",
					"+Subproject commit b",
				),
			),
		).toBeNull();
	});
});

describe("panelSearch", () => {
	it("keeps a known tab and a file, and nothing else", () => {
		expect(
			panelSearch({
				panel: "changes",
				file: "repo:src/a.ts#L2-L3",
				thread: "x",
			}),
		).toEqual({ panel: "changes", file: "repo:src/a.ts#L2-L3" });
	});

	it("drops an unknown tab and a file that is not a string", () => {
		expect(panelSearch({ panel: "nope", file: 3 })).toEqual({});
	});
});

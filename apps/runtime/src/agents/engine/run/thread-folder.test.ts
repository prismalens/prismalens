// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileChangeInside } from "./thread-actions.js";
import { sessionFolder } from "./thread-folder.js";

const write = (file_path: string) => ({
	kind: "edit",
	title: `Write ${file_path}`,
	rawInput: { file_path, content: "x" },
});

describe("sessionFolder", () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pl-session-folder-")));
	const app = join(base, "app");
	mkdirSync(app);
	const opts = { cwd: base, roots: { cwd: app, additional: [] } };

	it("resolves a relative edit from the run's cwd when the agent takes no directories, so ../x leaves the workspace", () => {
		const folder = sessionFolder(opts, false);
		expect(folder.cwd).toBe(base);
		expect(fileChangeInside(write("../x"), folder)).toBe(false);
		expect(fileChangeInside(write("app/x"), folder)).toBe(true);
	});

	it("resolves a relative edit from the chosen folder when the agent takes directories", () => {
		const folder = sessionFolder(opts, true);
		expect(folder.cwd).toBe(app);
		expect(fileChangeInside(write("../x"), folder)).toBe(true);
	});
});

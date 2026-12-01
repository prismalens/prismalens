// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isRemotePath } from "./remote-path.js";
import { classifySource } from "./repo-source.service.js";

const tempDir = mkdtempSync(join(tmpdir(), "pl-remote-path-"));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

describe("classifySource accepts a share a person typed", () => {
	it("classifies //host/share/repo as a folder at its resolved path", () => {
		expect(classifySource("//host/share/repo")).toEqual({
			kind: "folder",
			source: resolve("//host/share/repo"),
		});
	});

	// A backslash path is absolute only on Windows; POSIX treats it as relative.
	it.runIf(process.platform === "win32")(
		"classifies \\\\host\\share\\repo as a folder at \\\\host\\share\\repo on Windows",
		() => {
			expect(classifySource("\\\\host\\share\\repo")).toEqual({
				kind: "folder",
				source: "\\\\host\\share\\repo",
			});
		},
	);

	it("classifies a local absolute folder as a folder", () => {
		expect(classifySource(tempDir)).toEqual({
			kind: "folder",
			source: resolve(tempDir),
		});
	});
});

describe("isRemotePath", () => {
	it.each([
		"\\\\host\\share",
		"//host/share",
		"\\\\?\\UNC\\host\\share",
		"\\\\.\\pipe\\x",
		"/\\host\\share",
	])("is true for %s", (p) => {
		expect(isRemotePath(p)).toBe(true);
	});

	const localHome = process.platform === "win32" ? "C:\\Users\\x" : "/home/x";
	it.each([
		tempDir,
		localHome,
		"~/code",
		"https://github.com/a/b.git",
		"git@github.com:a/b.git",
	])("is false for %s", (p) => {
		expect(isRemotePath(p)).toBe(false);
	});
});

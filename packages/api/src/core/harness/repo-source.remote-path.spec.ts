// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { classifySource, RepoSourceService } from "./repo-source.service.js";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

const REFUSED =
	"Repository must be a folder on this computer, not a network share or device path";
const tempDir = mkdtempSync(join(tmpdir(), "pl-remote-path-"));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

describe("classifySource refuses network and device paths", () => {
	it.each([
		"\\\\host\\share\\repo",
		"//host/share/repo",
		"\\\\?\\UNC\\host\\share",
		"\\\\.\\pipe\\x",
		"/\\host\\share",
	])("refuses %s with the network-share message", (input) => {
		expect(() => classifySource(input)).toThrow(new Error(REFUSED));
	});

	it("still classifies a local absolute folder as a folder", () => {
		expect(classifySource(tempDir)).toEqual({
			kind: "folder",
			source: resolve(tempDir),
		});
	});
});

describe("RepoSourceService#checkFolder refuses network paths without touching the file system", () => {
	beforeEach(() => vi.mocked(fs.existsSync).mockClear());

	it.each(["\\\\host\\share\\repo", "//host/share/repo"])(
		"rejects %s as 'Not a folder on this computer' with 0 existsSync calls",
		async (folder) => {
			const service = new RepoSourceService();
			await expect(service.checkFolder(folder)).rejects.toThrow(
				new Error(`Not a folder on this computer: ${folder}`),
			);
			expect(vi.mocked(fs.existsSync)).toHaveBeenCalledTimes(0);
		},
	);
});

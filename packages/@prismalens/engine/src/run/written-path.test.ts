// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { pathAsWritten } from "./written-path.js";

const win = { root: "C:\\w\\app", platform: "win32" } as const;
const posix = { root: "/w/app", platform: "linux" } as const;

describe("pathAsWritten", () => {
	it.each([
		["src\\a.ts", "src/a.ts"],
		["./src/a.ts", "src/a.ts"],
		["src/../a.ts", "a.ts"],
		["C:\\w\\app\\src\\a.ts", "src/a.ts"],
		["c:/W/App/src/a.ts", "src/a.ts"],
		["C:\\w\\app", ""],
		["..notes/a.ts", "..notes/a.ts"],
	])("on Windows %s is %j from the folder", (written, rel) => {
		expect(pathAsWritten(win, written)).toBe(rel);
	});

	it.each([
		"\\\\server\\share\\a.ts",
		"//server/share/a.ts",
		"\\\\?\\C:\\w\\app\\a.ts",
		"\\\\.\\C:\\w\\app\\a.ts",
		"\\\\?\\UNC\\server\\share\\a.ts",
		"C:a.ts",
		"a.ts:hidden",
		"C:\\w\\app\\a.ts:hidden",
		"file://server/share/a.ts",
		"a.ts.",
		"src /a.ts",
		"C:\\w\\app-other\\a.ts",
		"D:\\w\\app\\a.ts",
		"..\\a.ts",
		"src/../../a.ts",
		"a\nb.ts",
		"a\0b.ts",
		"",
	])("on Windows %j is refused", (written) => {
		expect(pathAsWritten(win, written)).toBeNull();
	});

	it.each([
		["src/a.ts", "src/a.ts"],
		["/w/app/src/a.ts", "src/a.ts"],
		["docs/a:b.txt", "docs/a:b.txt"],
		["src/a\\b.ts", "src/a\\b.ts"],
	])("elsewhere %s is %j from the folder", (written, rel) => {
		expect(pathAsWritten(posix, written)).toBe(rel);
	});

	it.each(["/w/app-other/a.ts", "/w/App/a.ts", "../a.ts", "//server/share/a.ts", "a\u007fb.ts"])(
		"elsewhere %j is refused",
		(written) => {
			expect(pathAsWritten(posix, written)).toBeNull();
		},
	);

	it("a relative path starts at the working folder, and may leave it while it stays in the root", () => {
		const f = { ...posix, cwd: "/w/app/web" };

		expect([
			pathAsWritten(f, "cup.svg"),
			pathAsWritten(f, "../assets/x.png"),
			pathAsWritten(f, "../../x.png"),
		]).toEqual(["web/cup.svg", "assets/x.png", null]);
	});

	it("an absolute path may name the folder by its real path, only when the caller gives one", () => {
		const f = { root: "/var/w", platform: "darwin" } as const;

		expect([
			pathAsWritten({ ...f, realRoot: "/private/var/w" }, "/private/var/w/a.ts"),
			pathAsWritten(f, "/private/var/w/a.ts"),
		]).toEqual(["a.ts", null]);
	});

	it("a folder that itself sits on a share holds its own files and no other share's", () => {
		const f = { root: "\\\\nas\\team\\app", platform: "win32" } as const;

		expect([
			pathAsWritten(f, "\\\\nas\\team\\app\\src\\a.ts"),
			pathAsWritten(f, "//NAS/team/app/src/a.ts"),
			pathAsWritten(f, "\\\\nas\\other\\app\\a.ts"),
			pathAsWritten(f, "\\\\server\\team\\app\\a.ts"),
		]).toEqual(["src/a.ts", "src/a.ts", null, null]);
	});
});

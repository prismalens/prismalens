// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { homeRootCases } from "../../../../../../scripts/install/home-roots.mjs";
import { homePaths } from "../index.js";

const HOME_ROOTS_JSON = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../../../../scripts/install/home-roots.json",
);

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-cases-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const cases = homeRootCases(scratch, process.platform);
const validCases = cases.filter((c: { message: string | null }) => !c.message);
const refusedCases = cases.filter((c: { message: string | null }) =>
	Boolean(c.message),
);

describe("HOME0: home-roots.json machine-readable matrix (§3)", () => {
	it("home-roots.json holds 9 cases and homeRootCases returns the 8 unix and 8 win32 cases", () => {
		const rawJson = JSON.parse(readFileSync(HOME_ROOTS_JSON, "utf8")) as
			| Array<{ id?: string; name?: string; platforms?: string[] }>
			| { cases: Array<{ id?: string; name?: string; platforms?: string[] }> };
		const jsonEntries = Array.isArray(rawJson) ? rawJson : rawJson.cases;
		const idsFor = (os: "unix" | "win32") =>
			jsonEntries
				.filter((e) => !e.platforms || e.platforms.includes(os))
				.map((e) => e.id ?? e.name ?? "");
		const expectedUnix = idsFor("unix");
		const expectedWin32 = idsFor("win32");

		expect(jsonEntries).toHaveLength(9);
		expect(expectedUnix).toHaveLength(8);
		expect(expectedWin32).toHaveLength(8);
		expect(
			homeRootCases(scratch, "linux").map((c: { name: string }) => c.name),
		).toEqual(expectedUnix);
		expect(
			homeRootCases(scratch, "win32").map((c: { name: string }) => c.name),
		).toEqual(expectedWin32);
	});

	it.each(validCases)(
		"accepts valid case $name with exact home and installDir",
		(c: {
			name: string;
			env: Record<string, string>;
			user: string;
			home: string;
			install: string;
		}) => {
			const res = homePaths(c.env, process.platform, {
				packed: true,
				homedir: c.user,
			});
			expect(res.home).toBe(c.home);
			expect(res.installDir).toBe(c.install);
		},
	);

	it.each(refusedCases)(
		"refuses invalid case $name with HomePathsError and exact message",
		(c: {
			name: string;
			env: Record<string, string>;
			user: string;
			message: string;
		}) => {
			let caught: unknown;
			try {
				homePaths(c.env, process.platform, {
					packed: true,
					homedir: c.user,
				});
			} catch (error) {
				caught = error;
			}
			expect(caught).toMatchObject({
				name: "HomePathsError",
				message: c.message,
			});
		},
	);
});

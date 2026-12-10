// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { homeRootCases } from "../../../../../scripts/install/home-roots.mjs";
import { homePaths } from "../index.js";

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
	it("contains 9 cases from home-roots.json", () => {
		expect(cases).toHaveLength(9);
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

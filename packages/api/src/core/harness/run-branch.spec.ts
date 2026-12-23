// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { projectSlug, runBranch } from "./run-worktree.js";

describe("a run's branch name (#1020)", () => {
	it("is pl/<project>-<run> on a project thread", () => {
		expect(runBranch("r1", { project: "shop-monorepo" })).toBe(
			"pl/shop-monorepo-r1",
		);
	});

	it("is the bare run with no project, or one whose name leaves no slug", () => {
		expect(runBranch("r1", {})).toBe("pl/r1");
		expect(runBranch("r1", { project: "///" })).toBe(
			"pl/r1",
		);
	});

	it("lets only [a-z0-9-] from a project's name into the ref", () => {
		expect(projectSlug("Org/Shop API..lock")).toBe("org-shop-api-lock");
		expect(projectSlug(" ~^:?*[\\ ")).toBe("");
		expect(projectSlug(`${"a".repeat(39)}-b`)).toBe("a".repeat(39));
		expect(projectSlug("x".repeat(60))).toHaveLength(40);
	});
});

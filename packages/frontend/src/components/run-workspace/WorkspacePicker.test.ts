// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { defaultWorkspace, workspaceFields } from "./WorkspacePicker";

const base = (over: Partial<RunBase> = {}): RunBase => ({
	workspace: "worktree",
	branch: "main",
	head: "abc123",
	...over,
});

describe("defaultWorkspace", () => {
	it("takes the project's remembered choice over Settings", () => {
		expect(defaultWorkspace(base({ workIn: "checkout" }), "worktree")).toEqual({
			workIn: "checkout",
		});
		expect(defaultWorkspace(base({ workIn: "worktree" }), "checkout")).toEqual({
			workIn: "worktree",
		});
	});

	it("takes the Settings value when the project remembers none", () => {
		expect(defaultWorkspace(base(), "checkout")).toEqual({
			workIn: "checkout",
		});
		expect(defaultWorkspace(undefined, "checkout")).toEqual({
			workIn: "checkout",
		});
	});

	it("starts a new worktree when neither says", () => {
		expect(defaultWorkspace(base(), undefined)).toEqual({ workIn: "worktree" });
		expect(defaultWorkspace(undefined, undefined)).toEqual({
			workIn: "worktree",
		});
	});
});

describe("workspaceFields", () => {
	it("sends workIn alone for a new worktree or the checkout", () => {
		expect(workspaceFields({ workIn: "worktree" })).toEqual({
			workIn: "worktree",
		});
		expect(workspaceFields({ workIn: "checkout" })).toEqual({
			workIn: "checkout",
		});
	});

	it("sends the path alone for an existing worktree", () => {
		expect(workspaceFields({ worktree: "C:/work/shop-fix" })).toEqual({
			worktree: "C:/work/shop-fix",
		});
	});
});

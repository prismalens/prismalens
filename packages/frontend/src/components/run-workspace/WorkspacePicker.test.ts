// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	defaultWorkspace,
	shortPaths,
	workspaceFields,
} from "./WorkspacePicker";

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

describe("shortPaths", () => {
	it("reads each path by its last folder when no other path shares it", () => {
		expect(
			shortPaths(["C:/work/shop-fix", "C:/work/shop-spike"]),
		).toEqual(
			new Map([
				["C:/work/shop-fix", "shop-fix"],
				["C:/work/shop-spike", "shop-spike"],
			]),
		);
	});

	it("reads two folders with one name apart by their shortest unshared tail", () => {
		expect(shortPaths(["C:/alpha/latest", "C:/beta/latest"])).toEqual(
			new Map([
				["C:/alpha/latest", "alpha/latest"],
				["C:/beta/latest", "beta/latest"],
			]),
		);
	});

	it("goes as deep as the paths need, and leaves a folder with a unique name short", () => {
		expect(
			shortPaths([
				"/a/x/latest",
				"/b/x/latest",
				"/a/shop",
				String.raw`C:\one\two`,
			]),
		).toEqual(
			new Map([
				["/a/x/latest", "a/x/latest"],
				["/b/x/latest", "b/x/latest"],
				["/a/shop", "shop"],
				[String.raw`C:\one\two`, "two"],
			]),
		);
	});

	it("gives a lone path its last folder, and nothing for no paths", () => {
		expect(shortPaths(["/code/shop"])).toEqual(new Map([["/code/shop", "shop"]]));
		expect(shortPaths([])).toEqual(new Map());
	});
});

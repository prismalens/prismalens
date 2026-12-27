// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { MenuEntry } from "@/components/kit/Menu";
import { entryOf, runAction } from "@/components/kit/registry";
import type { FolderOpener } from "@/components/shared/folder-opener";
import type { DetailsCtx } from "./details.actions";
import "./details.actions";
import "../box/details.surface";

type Row = Exclude<MenuEntry, { separator: true }>;
const row = (e: MenuEntry | null): Row | null =>
	e && !("separator" in e) ? e : null;

const folderOf = (over: Partial<FolderOpener> = {}): FolderOpener => ({
	apps: [
		{ id: "vscode", label: "VS Code" },
		{ id: "zed", label: "Zed" },
		{ id: "system", label: "Files" },
	],
	current: "vscode",
	owner: true,
	open: vi.fn(),
	openIn: vi.fn(),
	terminal: vi.fn(),
	...over,
});

function makeCtx(overrides: Partial<DetailsCtx> = {}): DetailsCtx {
	return {
		branch: "fix/a",
		host: "github",
		pr: { number: 12, repo: "owner/repo" },
		ask: vi.fn(),
		openPr: vi.fn(),
		folder: folderOf(),
		facts: { is: {} },
		...overrides,
	};
}

describe("details actions (#1101)", () => {
	it("returns null for each action via entryOf unless its fact is set in facts.is", () => {
		const emptyCtx = makeCtx({ facts: { is: {} } });
		expect(entryOf("details.push", emptyCtx)).toBeNull();
		expect(entryOf("details.createPr", emptyCtx)).toBeNull();
		expect(entryOf("details.fixChecks", emptyCtx)).toBeNull();
		expect(entryOf("details.resolveConflicts", emptyCtx)).toBeNull();
		expect(entryOf("details.markReady", emptyCtx)).toBeNull();
		expect(entryOf("details.viewPr", emptyCtx)).toBeNull();
		expect(entryOf("details.openFolder", emptyCtx)).toBeNull();
		expect(entryOf("details.openIn", emptyCtx)).toBeNull();
		expect(entryOf("details.openTerminal", emptyCtx)).toBeNull();

		expect(
			entryOf("details.push", makeCtx({ facts: { is: { push: true } } })),
		).not.toBeNull();
		expect(
			entryOf(
				"details.createPr",
				makeCtx({ facts: { is: { createPr: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.fixChecks",
				makeCtx({ facts: { is: { fixChecks: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.resolveConflicts",
				makeCtx({ facts: { is: { resolveConflicts: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.markReady",
				makeCtx({ facts: { is: { markReady: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.viewPr",
				makeCtx({ facts: { is: { viewPr: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.openFolder",
				makeCtx({ facts: { is: { opens: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf("details.openIn", makeCtx({ facts: { is: { opens: true } } })),
		).not.toBeNull();
		expect(
			entryOf(
				"details.openTerminal",
				makeCtx({ facts: { is: { terminal: true } } }),
			),
		).not.toBeNull();
	});

	it("adapts action labels to code host: Create PR/MR, Ask the agent to fix checks/jobs, View PR/MR", () => {
		const ghCtx = makeCtx({
			host: "github",
			facts: { is: { createPr: true, fixChecks: true, viewPr: true } },
		});
		expect(row(entryOf("details.createPr", ghCtx))?.label).toBe("Create PR");
		expect(row(entryOf("details.fixChecks", ghCtx))?.label).toBe("Ask the agent to fix checks");
		expect(row(entryOf("details.viewPr", ghCtx))?.label).toBe("View PR");

		const glCtx = makeCtx({
			host: "gitlab",
			facts: { is: { createPr: true, fixChecks: true, viewPr: true } },
		});
		expect(row(entryOf("details.createPr", glCtx))?.label).toBe("Create MR");
		expect(row(entryOf("details.fixChecks", glCtx))?.label).toBe("Ask the agent to fix jobs");
		expect(row(entryOf("details.viewPr", glCtx))?.label).toBe("View MR");
	});

	it.each([
			["details.push", "push", "push"],
			["details.createPr", "createPr", "createPr"],
			["details.commit", "commit", "commit"],
			["details.createBranch", "createBranch", "createBranch"],
		] as const)("%s opens its own Git dialog without asking the agent", (id, fact, action) => {
			const ask = vi.fn();
			const gitDialog = vi.fn();
			const ctx = makeCtx({
				ask,
				gitDialog,
				facts: { is: { [fact]: true } },
			});
			row(entryOf(id, ctx))?.onSelect();
			expect(gitDialog, id).toHaveBeenCalledTimes(1);
			expect(gitDialog, id).toHaveBeenCalledWith(action);
			expect(ask, id).not.toHaveBeenCalled();
	});

	it("labels commit and create branch, and hides them without their fact", () => {
		const on = makeCtx({ facts: { is: { commit: true, createBranch: true } } });
		expect(row(entryOf("details.commit", on))?.label).toBe("Commit");
		expect(row(entryOf("details.createBranch", on))?.label).toBe(
			"Create branch",
		);
		const off = makeCtx({ facts: { is: {} } });
		expect(entryOf("details.commit", off)).toBeNull();
		expect(entryOf("details.createBranch", off)).toBeNull();
	});

	it.each([
			["details.commit", "commit"],
			["details.createBranch", "createBranch"],
			["details.push", "push"],
			["details.createPr", "createPr"],
			["details.branchAndPush", "branchAndPush"],
		] as const)("%s explains why it is disabled during a turn", (id, fact) => {
			const running = makeCtx({ facts: { is: { [fact]: true, running: true } } });
			const off = row(entryOf(id, running));
			expect(off?.disabled, id).toBe(true);
			expect(off?.why, id).toBe(
				"Wait for the turn to finish or stop it first.",
			);
			const idle = makeCtx({ facts: { is: { [fact]: true } } });
			expect(row(entryOf(id, idle))?.disabled, id).toBe(false);
	});

	it("does not throw when a git action runs without gitDialog", () => {
		const ask = vi.fn();
		const ctx = makeCtx({ ask, facts: { is: { push: true } } });
		expect(() => row(entryOf("details.push", ctx))?.onSelect()).not.toThrow();
		expect(ask).not.toHaveBeenCalled();
	});

	it("runs details.fixChecks and calls ask once with the fix checks prompt", () => {
		const ask = vi.fn();
		const ctx = makeCtx({
			host: "github",
			pr: { number: 12, repo: "owner/repo" },
			ask,
			facts: { is: { fixChecks: true } },
		});
		const entry = row(entryOf("details.fixChecks", ctx));
		entry?.onSelect();
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith(
			"Checks fail on PR #12 (owner/repo). Find the cause, fix it on this branch and push.",
		);
	});

	it("runs details.resolveConflicts through the app", () => {
		const perform = vi.fn();
		const ctx = makeCtx({ perform, facts: { is: { resolveConflicts: true } } });
		row(entryOf("details.resolveConflicts", ctx))?.onSelect();
		expect(perform).toHaveBeenCalledExactlyOnceWith("update");
		expect(ctx.ask).not.toHaveBeenCalled();
	});

	it("runs details.markReady through the app", () => {
		const perform = vi.fn();
		const ctx = makeCtx({ perform, facts: { is: { markReady: true } } });
		row(entryOf("details.markReady", ctx))?.onSelect();
		expect(perform).toHaveBeenCalledExactlyOnceWith("markReady");
		expect(ctx.ask).not.toHaveBeenCalled();
	});

	it("runs details.viewPr and calls openPr once", () => {
		const openPr = vi.fn();
		const ctx = makeCtx({
			openPr,
			facts: { is: { viewPr: true } },
		});
		const entry = row(entryOf("details.viewPr", ctx));
		entry?.onSelect();
		expect(openPr).toHaveBeenCalledTimes(1);
	});

	it("runs details.openFolder and opens the folder once", () => {
		const open = vi.fn();
		const ctx = makeCtx({
			folder: folderOf({ open }),
			facts: { is: { opens: true } },
		});
		const entry = row(entryOf("details.openFolder", ctx));
		expect(entry?.label).toBe("Open folder");
		entry?.onSelect();
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("runs details.openTerminal and opens the terminal once", () => {
		const terminal = vi.fn();
		const ctx = makeCtx({
			folder: folderOf({ terminal }),
			facts: { is: { terminal: true } },
		});
		const entry = row(entryOf("details.openTerminal", ctx));
		expect(entry?.label).toBe("Open terminal here");
		entry?.onSelect();
		expect(terminal).toHaveBeenCalledTimes(1);
	});

	it("lists every app under Open in, ticks the default and opens the pick (#1176)", () => {
		const openIn = vi.fn();
		const open = vi.fn();
		const ctx = makeCtx({
			folder: folderOf({ openIn, open }),
			facts: { is: { opens: true } },
		});
		const entry = row(entryOf("details.openIn", ctx));
		expect(entry?.label).toBe("Open in");
		const apps = (entry?.items ?? []).map(row);
		expect(apps.map((a) => [a?.label, a?.checked])).toEqual([
			["VS Code", true],
			["Zed", false],
			["Files", false],
		]);

		apps[1]?.onSelect();
		expect(openIn).toHaveBeenCalledExactlyOnceWith("zed");

		// The row holds the choices and opens nothing itself.
		entry?.onSelect();
		expect(open).not.toHaveBeenCalled();
		expect(openIn).toHaveBeenCalledTimes(1);
	});

	it("ends Open in with the owner's default, off, on another device (#1176)", () => {
		const ctx = makeCtx({
			folder: folderOf({ owner: false }),
			facts: { is: { opens: true } },
		});
		const last = row(
			(row(entryOf("details.openIn", ctx))?.items ?? []).at(-1) ?? null,
		);
		expect(last?.label).toBe("Default set by the owner");
		expect(last?.disabled).toBe(true);
	});

	it("details.branchAndPush opens the dialog as branchAndPush when the branch is pushable (#1176) @behaviour:one-operation#shared", () => {
		const ask = vi.fn();
		const gitDialog = vi.fn();
		const ctx = makeCtx({
			ask,
			gitDialog,
			newBranch: { name: "prismalens/fix-123456", pushable: true },
			facts: { is: { branchAndPush: true } },
		});
		const entry = row(entryOf("details.branchAndPush", ctx));
		expect(entry?.label).toBe("Create branch and push");
		entry?.onSelect();
		expect(gitDialog).toHaveBeenCalledTimes(1);
		expect(gitDialog).toHaveBeenCalledWith("branchAndPush");
		expect(ask).not.toHaveBeenCalled();
	});

	it("details.branchAndPush falls back to createBranch when the branch is not pushable", () => {
		const gitDialog = vi.fn();
		const ask = vi.fn();
		const ctx = makeCtx({
			ask,
			gitDialog,
			newBranch: { name: "prismalens/fix-123456", pushable: false },
			facts: { is: { branchAndPush: true } },
		});
		const entry = row(entryOf("details.branchAndPush", ctx));
		expect(entry?.label).toBe("Create branch");
		entry?.onSelect();
		expect(gitDialog).toHaveBeenCalledTimes(1);
		expect(gitDialog).toHaveBeenCalledWith("createBranch");
		expect(ask).not.toHaveBeenCalled();
	});

	it("details.branchAndPush falls back to createBranch when newBranch is absent", () => {
		const gitDialog = vi.fn();
		const ctx = makeCtx({ gitDialog, facts: { is: { branchAndPush: true } } });
		row(entryOf("details.branchAndPush", ctx))?.onSelect();
		expect(gitDialog).toHaveBeenCalledTimes(1);
		expect(gitDialog).toHaveBeenCalledWith("createBranch");
	});
});

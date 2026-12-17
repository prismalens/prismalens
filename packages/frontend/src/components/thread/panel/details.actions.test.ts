// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { MenuEntry } from "@/components/kit/Menu";
import { entryOf, runAction } from "@/components/kit/registry";
import type { DetailsCtx } from "./details.actions";
import "./details.actions";
import "./details.surface";

type Row = Exclude<MenuEntry, { separator: true }>;
const row = (e: MenuEntry | null): Row | null =>
	e && !("separator" in e) ? e : null;

function makeCtx(overrides: Partial<DetailsCtx> = {}): DetailsCtx {
	return {
		branch: "fix/a",
		host: "github",
		pr: { number: 12, repo: "owner/repo" },
		ask: vi.fn(),
		openPr: vi.fn(),
		openFolder: vi.fn(),
		openTerminal: vi.fn(),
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
				makeCtx({ facts: { is: { folder: true } } }),
			),
		).not.toBeNull();
		expect(
			entryOf(
				"details.openTerminal",
				makeCtx({ facts: { is: { terminal: true } } }),
			),
		).not.toBeNull();
	});

	it("adapts action labels to code host: Create PR/MR, Fix checks/jobs, View PR/MR", () => {
		const ghCtx = makeCtx({
			host: "github",
			facts: { is: { createPr: true, fixChecks: true, viewPr: true } },
		});
		expect(row(entryOf("details.createPr", ghCtx))?.label).toBe("Create PR");
		expect(row(entryOf("details.fixChecks", ghCtx))?.label).toBe("Fix checks");
		expect(row(entryOf("details.viewPr", ghCtx))?.label).toBe("View PR");

		const glCtx = makeCtx({
			host: "gitlab",
			facts: { is: { createPr: true, fixChecks: true, viewPr: true } },
		});
		expect(row(entryOf("details.createPr", glCtx))?.label).toBe("Create MR");
		expect(row(entryOf("details.fixChecks", glCtx))?.label).toBe("Fix jobs");
		expect(row(entryOf("details.viewPr", glCtx))?.label).toBe("View MR");
	});

	it("opens the git dialog with its own action, never asks the agent", () => {
		const cases = [
			["details.push", "push", "push"],
			["details.createPr", "createPr", "createPr"],
			["details.commit", "commit", "commit"],
			["details.createBranch", "createBranch", "createBranch"],
		] as const;
		for (const [id, fact, action] of cases) {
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
		}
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

	it("disables the dialog actions with a reason while a turn is running", () => {
		for (const [id, fact] of [
			["details.commit", "commit"],
			["details.createBranch", "createBranch"],
			["details.push", "push"],
			["details.createPr", "createPr"],
			["details.branchAndPush", "branchAndPush"],
		] as const) {
			const running = makeCtx({ facts: { is: { [fact]: true, running: true } } });
			const off = row(entryOf(id, running));
			expect(off?.disabled, id).toBe(true);
			expect(off?.why, id).toBe(
				"Wait for the turn to finish or stop it first.",
			);
			const idle = makeCtx({ facts: { is: { [fact]: true } } });
			expect(row(entryOf(id, idle))?.disabled, id).toBe(false);
		}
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

	it("runs details.resolveConflicts and calls ask once with the resolve conflicts prompt", () => {
		const ask = vi.fn();
		const ctx = makeCtx({
			branch: "fix/a",
			pr: { number: 12, repo: "owner/repo" },
			ask,
			facts: { is: { resolveConflicts: true } },
		});
		const entry = row(entryOf("details.resolveConflicts", ctx));
		entry?.onSelect();
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith(
			"PR #12 (owner/repo) conflicts with its base. Merge the base into `fix/a`, resolve the conflicts, run the tests and push.",
		);
	});

	it("runs details.markReady and calls ask once with the mark ready prompt", () => {
		const ask = vi.fn();
		const ctx = makeCtx({
			pr: { number: 12, repo: "owner/repo" },
			ask,
			facts: { is: { markReady: true } },
		});
		const entry = row(entryOf("details.markReady", ctx));
		entry?.onSelect();
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith("Mark PR #12 (owner/repo) ready for review.");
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

	it("runs details.openFolder and calls openFolder once", () => {
		const openFolder = vi.fn();
		const ctx = makeCtx({
			openFolder,
			facts: { is: { folder: true } },
		});
		const entry = row(entryOf("details.openFolder", ctx));
		entry?.onSelect();
		expect(openFolder).toHaveBeenCalledTimes(1);
	});

	it("runs details.openTerminal and calls openTerminal once", () => {
		const openTerminal = vi.fn();
		const ctx = makeCtx({
			openTerminal,
			facts: { is: { terminal: true } },
		});
		const entry = row(entryOf("details.openTerminal", ctx));
		entry?.onSelect();
		expect(openTerminal).toHaveBeenCalledTimes(1);
	});

	it("evaluates open-in choices with when, checked, and run (#1176)", () => {
		const openIn = vi.fn();
		const ctx = makeCtx({
			openIn,
			editor: {
				current: "vscode",
				label: (e) => (e === "system" ? "Files" : e.toUpperCase()),
			},
			facts: {
				is: {
					folder: true,
					"has.vscode": true,
					"has.zed": true,
					notOwner: true,
				},
			},
		});

		const vs = row(entryOf("details.openIn.vscode", ctx));
		expect(vs?.label).toBe("VSCODE");
		expect(vs?.checked).toBe(true);
		vs?.onSelect();
		expect(openIn).toHaveBeenCalledWith("vscode");

		const zed = row(entryOf("details.openIn.zed", ctx));
		expect(zed?.label).toBe("ZED");
		expect(zed?.checked).toBe(false);

		// Cursor is not installed in facts.is
		expect(entryOf("details.openIn.cursor", ctx)).toBeNull();

		// system uses folder fact and FILES_WORD/label
		const sys = row(entryOf("details.openIn.system", ctx));
		expect(sys?.label).toBe("Files");
		expect(sys?.checked).toBe(false);

		// Non-owner row
		const ownerDef = row(entryOf("details.ownerDefault", ctx));
		expect(ownerDef?.label).toBe("Default set by the owner");
		expect(ownerDef?.disabled).toBe(true);

		// For owner, ownerDefault is not shown
		const ownerCtx = makeCtx({
			facts: { is: { folder: true, notOwner: false } },
		});
		expect(entryOf("details.ownerDefault", ownerCtx)).toBeNull();
	});

	it("details.branchAndPush opens the dialog as branchAndPush when the branch is pushable (#1176)", () => {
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

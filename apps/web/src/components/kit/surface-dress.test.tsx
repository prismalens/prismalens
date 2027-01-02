// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppCtx } from "@/components/shell/app.actions";
import { orderEntries } from "@/lib/actions/menu-entries";
import { surfaceEntries } from "@/lib/actions/registry";
import { useAppCommand } from "@/lib/app-commands";
import { renderWithApp } from "@/test/render";
import { ariaKeys } from "./MenuRow";
import { SurfaceList, SurfaceMore } from "./Surface";

const ALL: AppCtx = {
	facts: {
		is: {
			paneBrowser: true,
			terminal: true,
			paneChanges: true,
			paneFiles: true,
			panePulls: true,
			paneSubagents: true,
		},
	},
} as AppCtx;
const NONE = { facts: { is: {} } } as AppCtx;
const SIX = [
	"paneBrowser",
	"terminal",
	"paneChanges",
	"paneFiles",
	"panePulls",
	"paneSubagents",
];

const rowsOf = (...args: Parameters<typeof surfaceEntries<"pane.open">>) =>
	orderEntries(surfaceEntries(...args)).map((e) => {
		if ("separator" in e) return "-";
		return e.id;
	});
const rowOf = (
	ctx: AppCtx,
	id: string,
	dress?: Parameters<typeof surfaceEntries>[3],
) => {
	const row = surfaceEntries("pane.open", "more", ctx, dress).find(
		(e) => e.id === id,
	);
	if (!row || "separator" in row) throw new Error(`no row ${id}`);
	return row;
};

function Handler({ run }: { run: () => void }) {
	useAppCommand("paneFiles", run);
	return null;
}

describe("surfaceEntries of the panel's +", () => {
	it("lists the types on a click, and Reopen closed tab after them on a right-click", () => {
		const closed = {
			facts: { is: { ...ALL.facts.is, reopenTab: true } },
		} as AppCtx;
		expect(rowsOf("pane.open", "more", closed)).toEqual(SIX);
		expect(rowsOf("pane.open", "context", closed)).toEqual([
			...SIX,
			"-",
			"reopenTab",
		]);
	});

	it("lists a row whose action cannot run only when it is told why", () => {
		expect(rowsOf("pane.open", "more", NONE)).toEqual([]);
		expect(
			rowsOf("pane.open", "more", NONE, {
				"app.paneFiles": { why: "No code here" },
				"app.paneBrowser": { label: "Browser" },
			}),
		).toEqual(["paneFiles"]);
		const row = rowOf(NONE, "paneFiles", {
			"app.paneFiles": { why: "No code here" },
		});
		expect([row.label, row.disabled, row.why]).toEqual([
			"Open Files",
			true,
			"No code here",
		]);
	});

	it("draws a dressed row with its label, and runs its own run", async () => {
		const own = vi.fn();
		const action = vi.fn();
		await renderWithApp(<Handler run={action} />);
		const row = rowOf(ALL, "paneFiles", {
			"app.paneFiles": { label: "Files", run: own },
		});
		expect([row.label, row.disabled, row.why]).toEqual([
			"Files",
			false,
			undefined,
		]);
		act(() => row.onSelect?.());
		expect([own.mock.calls.length, action.mock.calls.length]).toEqual([1, 0]);
	});

	it("leaves a row with no dress as its action has it", async () => {
		const action = vi.fn();
		await renderWithApp(<Handler run={action} />);
		const row = rowOf(ALL, "paneFiles", {
			"app.paneChanges": { label: "Changes", why: "No code here" },
		});
		expect([row.label, row.disabled, row.why]).toEqual([
			"Open Files",
			false,
			undefined,
		]);
		act(() => row.onSelect?.());
		expect(action.mock.calls.length).toBe(1);
	});
});

describe("SurfaceMore's dress", () => {
	it("draws the rows it is given dressed, in the surface's order", async () => {
		await renderWithApp(
			<SurfaceMore
				id="pane.open"
				ctx={NONE}
				open
				onOpenChange={() => {}}
				dress={{
					"app.paneFiles": { label: "Files", why: "No code here" },
					"app.paneBrowser": { label: "Browser", why: "Not now" },
				}}
			/>,
		);
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(
			[...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
				(el) => [el.dataset.testid, el.textContent],
			),
		).toEqual([
			["menu-paneBrowser", "BrowserNot now"],
			["menu-paneFiles", "FilesNo code here"],
		]);
	});
});

const load = () =>
	act(async () => {
		await vi.dynamicImportSettled();
	});
const byId = (testId: string) => {
	const el = document.body.querySelector<HTMLElement>(
		`[data-testid="${testId}"]`,
	);
	if (!el) throw new Error(`nothing matches ${testId}`);
	return el;
};

/** Files off with a way on, Changes off without one, Browser its own run. */
function presses() {
	const run = { files: vi.fn(), changes: vi.fn(), browser: vi.fn() };
	const blocked = vi.fn();
	const dress = {
		"app.paneFiles": { why: "No code here", blocked, run: run.files },
		"app.paneChanges": { why: "No code here", run: run.changes },
		"app.paneBrowser": { run: run.browser },
	};
	const ctx = { facts: { is: { paneBrowser: true } } } as AppCtx;
	const counts = () =>
		[blocked, run.files, run.changes, run.browser].map(
			(f) => f.mock.calls.length,
		);
	return { dress, ctx, counts };
}

describe("a blocked row", () => {
	it("carries its blocked call into the entry", () => {
		const blocked = vi.fn();
		const row = rowOf(NONE, "paneFiles", {
			"app.paneFiles": { why: "No code here", blocked },
		});
		row.blocked?.();
		expect([row.disabled, blocked.mock.calls.length]).toEqual([true, 1]);
	});

	it("in a list calls blocked and never run, and a disabled row without it does nothing", async () => {
		const { dress, ctx, counts } = presses();
		await renderWithApp(
			<SurfaceList id="pane.open" ctx={ctx} dress={dress} testId="row" />,
		);
		await load();
		const files = byId("row-paneFiles") as HTMLButtonElement;
		expect([files.getAttribute("aria-disabled"), files.disabled]).toEqual([
			"true",
			false,
		]);
		expect(byId("row-paneFiles-why").textContent).toBe("No code here");
		await act(async () => files.click());
		expect(counts()).toEqual([1, 0, 0, 0]);
		await act(async () => byId("row-paneChanges").click());
		expect(counts()).toEqual([1, 0, 0, 0]);
		await act(async () => byId("row-paneBrowser").click());
		expect(counts()).toEqual([1, 0, 0, 1]);
	});

	it("in a menu can be pressed, and a disabled row without blocked cannot", async () => {
		const { dress, ctx, counts } = presses();
		await renderWithApp(
			<SurfaceMore
				id="pane.open"
				ctx={ctx}
				dress={dress}
				open
				onOpenChange={() => {}}
			/>,
		);
		await load();
		const files = byId("menu-paneFiles");
		const changes = byId("menu-paneChanges");
		expect(
			[files, changes].map((el) => [
				el.getAttribute("aria-disabled"),
				el.hasAttribute("data-disabled"),
			]),
		).toEqual([
			["true", false],
			["true", true],
		]);
		await act(async () => changes.click());
		expect(counts()).toEqual([0, 0, 0, 0]);
		await act(async () => files.click());
		expect(counts()).toEqual([1, 0, 0, 0]);
	});
});

describe("ariaKeys", () => {
	it("names Mod as the platform's key, and no binding as nothing", () => {
		expect([ariaKeys("Mod+B"), ariaKeys(""), ariaKeys(undefined)]).toEqual([
			"Control+B",
			undefined,
			undefined,
		]);
	});
});

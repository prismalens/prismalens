// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppCtx } from "@/components/shell/app.actions";
import { useAppCommand } from "@/lib/app-commands";
import { renderWithApp } from "@/test/render";
import { surfaceEntries } from "./registry";
import { SurfaceMore } from "./Surface";

const ALL: AppCtx = {
	facts: {
		is: {
			paneBrowser: true,
			terminal: true,
			paneChanges: true,
			paneFiles: true,
			panePulls: true,
			paneSubagents: true,
			reopenTab: true,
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
	surfaceEntries(...args).map((e) => {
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
	it("keeps Reopen closed tab to the right-click menu", () => {
		expect(rowsOf("pane.open", "more", ALL)).toEqual(SIX);
		expect(rowsOf("pane.open", "context", ALL)).toEqual([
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

	it("draws a dressed row with its label and note, and runs its own run", async () => {
		const own = vi.fn();
		const action = vi.fn();
		await renderWithApp(<Handler run={action} />);
		const row = rowOf(ALL, "paneFiles", {
			"app.paneFiles": { label: "Files", note: "3 new", run: own },
		});
		expect([row.label, row.note, row.disabled, row.why]).toEqual([
			"Files",
			"3 new",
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
		expect([row.label, row.note, row.disabled, row.why]).toEqual([
			"Open Files",
			undefined,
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

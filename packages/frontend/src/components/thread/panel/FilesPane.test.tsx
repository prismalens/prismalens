// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { type EvidenceFiles, FilesPane } from "./FilesPane";

vi.mock("@/components/run/RunFileTree", () => ({
	RunFileTree: ({ mode }: { mode: string }) => (
		<button type="button" data-testid="tree">
			{mode}
		</button>
	),
}));

const files = (touched: number): EvidenceFiles => ({
	runId: "r1",
	workspace: {
		layout: "single",
		repos: [{ name: "repo", head: "abc" }],
	} as unknown as RunWorkspace,
	touched: Array.from(
		{ length: touched },
		() => ({}) as EvidenceFiles["touched"][number],
	),
	onOpen: () => {},
	stepFile: () => null,
});

async function mount(touched: number) {
	const app = await renderWithApp(<FilesPane files={files(touched)} />);
	const settle = () =>
		act(async () => {
			await vi.dynamicImportSettled();
		});
	await settle();
	const one = (testId: string) => {
		const el = app.container.querySelector<HTMLElement>(
			`[data-testid="${testId}"]`,
		);
		if (!el) throw new Error(`nothing matches ${testId}`);
		return el;
	};
	return {
		one,
		/** Which toggle is pressed, as [Touched, All files]. */
		pressed: () =>
			["files-mode-touched", "files-mode-all"].map((id) =>
				one(id).getAttribute("aria-pressed"),
			),
		tree: () => one("tree").textContent,
		touch: async (n: number) => {
			await app.rerender(<FilesPane files={files(n)} />);
			await settle();
		},
		settle,
	};
}
const ALL = ["false", "true"];
const TOUCHED = ["true", "false"];
const press = (el: Element, type: "pointerdown" | "keydown") =>
	act(async () => {
		el.dispatchEvent(new Event(type, { bubbles: true }));
	});

describe("FilesPane mode", () => {
	it("opens on All files when nothing was touched", async () => {
		const pane = await mount(0);
		expect(pane.pressed()).toEqual(ALL);
		expect(pane.tree()).toBe("all");
	});

	it("opens on Touched when a file was touched", async () => {
		const pane = await mount(1);
		expect(pane.pressed()).toEqual(TOUCHED);
		expect(pane.tree()).toBe("touched");
	});

	it("moves to Touched when a file is touched before the person presses anything", async () => {
		const pane = await mount(0);
		await press(document.body, "pointerdown");
		await press(document.body, "keydown");
		await pane.touch(1);
		expect(pane.pressed()).toEqual(TOUCHED);
		expect(pane.tree()).toBe("touched");
	});

	it.each(["pointerdown", "keydown"] as const)(
		"stays on All files when a file is touched after a %s in the pane",
		async (type) => {
			const pane = await mount(0);
			await press(pane.one("tree"), type);
			await pane.touch(1);
			expect(pane.pressed()).toEqual(ALL);
			expect(pane.tree()).toBe("all");
		},
	);

	it("says no file was read when the person picks Touched with none", async () => {
		const pane = await mount(0);
		await act(async () => pane.one("files-mode-touched").click());
		expect(pane.pressed()).toEqual(TOUCHED);
		expect(pane.one("files-none").textContent).toBe(
			"This run read no files. All files shows the code it was given.",
		);
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadFolder } from "@prismalens/contracts";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { FolderTree } from "./FolderTree";

const names = (folders: string[]): ThreadFolder => ({
	state: "ok",
	folders,
	files: [],
	stamp: null,
});

it("says beside an open folder with no rows whether it is empty, did not load or can't be opened", async () => {
	const list = ({ query }: ApiRequest) => {
		if (!query.path) return names(["denied", "failing", "hollow"]);
		if (query.path === "failing") throw new Error("500");
		if (query.path === "denied")
			return { state: "unavailable", reason: "unreadable" };
		return names([]);
	};
	const { container } = await renderWithApp(
		<div style={{ height: 400 }}>
			<FolderTree
				threadId="t1"
				roots={["."]}
				live={false}
				marks={[]}
				returning={null}
				onOpen={() => {}}
			/>
		</div>,
		{ api: { "threadFiles.list": list } },
	);
	const row = (path: string) => {
		for (const el of container.querySelectorAll("*")) {
			const at = el.shadowRoot?.querySelector<HTMLElement>(
				`[data-item-path="${path}/"]`,
			);
			if (at) return at;
		}
		throw new Error(`no row for ${path}`);
	};
	const note = (path: string) =>
		row(path).querySelector('[data-item-section="decoration"]')?.textContent;
	await vi.waitFor(() => row("hollow"));
	expect(["denied", "failing", "hollow"].map(note)).toEqual([
		undefined,
		undefined,
		undefined,
	]);
	for (const path of ["denied", "failing", "hollow"])
		await act(async () => row(path).click());
	await vi.waitFor(() =>
		expect(["denied", "failing", "hollow"].map(note)).toEqual([
			"Can't be opened",
			"Did not load",
			"Empty",
		]),
	);
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { BoxStage, boxCases } from "@/design/gallery.box";
import { partStates } from "@/registry/parts";
import { renderWithApp } from "@/test/render";
import { threadDetails } from "./details.surface";

vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({
		children,
		to: _to,
		search: _search,
		params: _params,
		...p
	}: Record<string, unknown> & { children: React.ReactNode }) => (
		<a href="/" {...p}>
			{children}
		</a>
	),
	useNavigate: () => () => {},
}));

/** The states each part is drawn in, by a gallery case; a part that draws nothing is `absent`. */
async function drawn(id: string, part: string): Promise<string[]> {
	const state = boxCases.find((c) => c.id === id);
	if (!state) throw new Error(`the gallery has no case ${id}`);
	const app = await renderWithApp(<BoxStage state={state} />);
	await act(async () => {
		await vi.dynamicImportSettled();
		await new Promise((r) => setTimeout(r, 0));
	});
	const found = [
		...app.container.querySelectorAll<HTMLElement>(`[data-part="${part}"]`),
	].map((el) => el.dataset.is ?? "");
	return found.length ? found : ["absent"];
}

it.each(partStates(threadDetails))(
	"%s, %s: the gallery's %s draws it",
	async (part, state, id) => {
		expect(await drawn(id, part)).toContain(state);
	},
);

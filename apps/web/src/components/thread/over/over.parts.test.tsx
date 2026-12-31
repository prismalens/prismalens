// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it } from "vitest";
import { OverStage, overCases } from "@/design/gallery.over";
import { partStates } from "@/registry/parts";
import { renderWithApp } from "@/test/render";
import { threadOver } from "./over.surface";

/** The states each part is drawn in, by a gallery case; a part that draws nothing is `absent`. */
async function drawn(id: string, part: string): Promise<string[]> {
	const state = overCases.find((c) => c.id === id);
	if (!state) throw new Error(`the gallery has no case ${id}`);
	const app = await renderWithApp(<OverStage state={state} />);
	await act(async () => {
		await new Promise((r) => setTimeout(r, 0));
	});
	const found = [
		...app.container.querySelectorAll<HTMLElement>(`[data-part="${part}"]`),
	].map((el) => el.dataset.is ?? "");
	return found.length ? found : ["absent"];
}

it.each(partStates(threadOver))(
	"%s, %s: the gallery's %s draws it",
	async (part, state, id) => {
		expect(await drawn(id, part)).toContain(state);
	},
);

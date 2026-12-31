// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { putDraftText, useDraftText } from "./thread-drafts";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("redraws a thread's reader with each change to its own box, and never for another thread's", async () => {
	const drawn: string[] = [];
	function Reader() {
		drawn.push(useDraftText("x"));
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Reader />));

	await act(async () => putDraftText("y", "another thread"));
	expect(drawn).toEqual([""]);
	await act(async () => putDraftText("x", "this one"));
	await act(async () => putDraftText("x", ""));
	expect(drawn).toEqual(["", "this one", ""]);

	await act(async () => root.unmount());
	putDraftText("y", "");
});

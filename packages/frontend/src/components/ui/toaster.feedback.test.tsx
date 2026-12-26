// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it } from "vitest";
import { confirmed, failed } from "@/lib/feedback";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Toaster } from "./toaster";

const shown = () =>
	[...document.querySelectorAll('[data-float="toast"]')].map(
		(t) => t.textContent,
	);

it("offers a result's Undo while a failure stands, and shows the failure again once it is pressed", async () => {
	const undone: string[] = [];
	await renderWithApp(
		<Toaster>
			<p>Page</p>
		</Toaster>,
	);
	await act(async () => failed({ what: "Not copied", why: "Closed." }));
	await waitForUi(() => expect(shown()).toEqual(["Not copiedClosed."]));
	await act(async () =>
		confirmed({
			what: "Turn undone",
			action: {
				label: "Undo",
				onClick: () => undone.push("undo"),
				testId: "undo",
			},
		}),
	);
	expect(shown()).toEqual(["Turn undoneUndo"]);
	await act(async () =>
		document.querySelector<HTMLButtonElement>('[data-testid="undo"]')?.click(),
	);
	expect(undone).toEqual(["undo"]);
	expect(shown()).toEqual(["Not copiedClosed."]);
});

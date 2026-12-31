// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it } from "vitest";
import { confirmed, failed } from "@/lib/feedback";
import { toast } from "@/lib/toast";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Toaster } from "./toaster";

const shown = () =>
	[...document.querySelectorAll('[data-float="toast"]')].map((t) => {
		const seen = t.cloneNode(true) as Element;
		for (const said of seen.querySelectorAll(".sr-only")) said.remove();
		return seen.textContent;
	});

it("shows a failure again once a result's time is up, its Undo is pressed, or a toast raised without the presenter ends", async () => {
	const undone: string[] = [];
	await renderWithApp(
		<Toaster>
			<p>Page</p>
		</Toaster>,
	);
	await act(async () =>
		failed({ key: "copy:a", what: "Not copied", why: "Closed." }),
	);
	await waitForUi(() => expect(shown()).toEqual(["Not copiedClosed."]));

	await act(async () => confirmed({ what: "Link copied", duration: 300 }));
	expect(shown()).toEqual(["Link copied"]);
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

	await act(async () => void toast({ title: "Compact view", duration: 300 }));
	expect(shown()).toEqual(["Compact view"]);
	await waitForUi(() => expect(shown()).toEqual(["Not copiedClosed."]));
});

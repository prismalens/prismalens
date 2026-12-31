// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { MessageResponse } from "@/components/ai/message";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function draw(key: string, text: string, fresh: boolean) {
	const host = document.createElement("div");
	const root = createRoot(host);
	await act(async () =>
		root.render(
			<MessageResponse fade={{ key, fresh }}>{text}</MessageResponse>,
		),
	);
	return {
		faded: () =>
			Array.from(host.querySelectorAll("[data-md-block]"), (b) =>
				b.classList.contains("reply-fade"),
			),
		grow: (next: string) =>
			act(async () =>
				root.render(
					<MessageResponse fade={{ key, fresh: true }}>{next}</MessageResponse>,
				),
			),
		close: () => act(async () => root.unmount()),
	};
}

it("fades each block that arrives while watched, and none that was already there", async () => {
	const row = await draw("t:already", "Here before.", false);
	expect(row.faded()).toEqual([false]);
	await row.grow("Here before.\n\nNew.");
	expect(row.faded()).toEqual([false, true]);
	await row.close();
});

it("does not fade a block again when the row is drawn anew after the fade", async () => {
	const first = await draw("t:remount", "One.", true);
	expect(first.faded()).toEqual([true]);
	await first.close();
	await new Promise((done) => setTimeout(done, 650));
	const again = await draw("t:remount", "One.", true);
	expect(again.faded()).toEqual([false]);
	await again.close();
});

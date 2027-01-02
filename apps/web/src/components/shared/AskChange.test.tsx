// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/wire";
import { act } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { AskChange } from "./AskCommand";

const host = vi.hoisted(() => ({ down: true }));
vi.mock("./AskEdits", async (original) => {
	const real = await original<typeof import("./AskEdits")>();
	return {
		get default() {
			if (host.down) throw new Error("Failed to fetch the module");
			return real.default;
		},
	};
});

// The first load of the diff view can outlast one test on a busy machine.
beforeAll(() => vi.importActual("./AskEdits"), 60_000);

it("says the change can't be loaded beside the answers, and Retry shows it", async () => {
	const ask = {
		askId: "a",
		permission: { edits: [{ path: "src/a.ts", old: "a", new: "b" }] },
	} as PendingAsk;
	await renderWithApp(
		<>
			<AskChange ask={ask} />
			<button type="button">Approve</button>
		</>,
	);
	const settle = () =>
		act(async () => {
			await vi.dynamicImportSettled();
		});
	const retry = () =>
		[...document.querySelectorAll<HTMLElement>("[role=alert] button")].find(
			(b) => b.textContent === "Retry",
		);
	const lines = () =>
		[...document.querySelectorAll('[data-testid="step-change"] > span')].map(
			(l) => l.textContent,
		);
	await settle();
	expect(retry()).toBeTruthy();
	expect(document.body.textContent).toContain("Approve");

	host.down = false;
	await act(async () => retry()?.click());
	await settle();
	expect(lines()).toEqual(["-a", "+b"]);
	expect(retry()).toBeUndefined();
});

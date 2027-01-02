// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrCtx } from "@/components/thread/panel/pr.actions";
import { resetAdmission } from "@/lib/actions/admission";
import { ActionButton } from "./ActionButton";

describe("ActionButton", () => {
	let root: Root;
	let host: HTMLDivElement;

	beforeEach(() => {
		resetAdmission();
		host = document.body.appendChild(document.createElement("div"));
		root = createRoot(host);
	});

	afterEach(() => {
		act(() => root.unmount());
		host.remove();
	});

	it("is off while its action runs and on again after, for a target that never changes", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const ctx: PrCtx = {
			url: "https://example.test/pr/1",
			openPanel: () => undefined,
			refresh: (() => held) as () => void,
			draftFix: () => undefined,
			fixChecks: () => undefined,
			fixComments: () => undefined,
			facts: { is: { refreshable: true } },
		};
		act(() =>
			root.render(
				<ActionButton action="pr.refresh" ctx={ctx}>
					Refresh
				</ActionButton>,
			),
		);
		const button = host.querySelector("button");
		if (!button) throw new Error("no button");
		act(() => button.click());
		expect(button.disabled).toBe(true);
		await act(async () => {
			release();
			await held;
		});
		expect(button.disabled).toBe(false);
	});
});

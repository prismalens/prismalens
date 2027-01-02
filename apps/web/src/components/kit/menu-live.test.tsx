// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetAdmission } from "@/lib/actions/admission";
import { entryOf, runAction } from "@/lib/actions/registry";
import type { PrCtx } from "../thread/panel/pr.actions";
import { Menu } from "./Menu";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

function ctx(refresh: () => unknown): PrCtx {
	return {
		url: "https://example.test/pr/1",
		openPanel: () => undefined,
		refresh: refresh as () => void,
		draftFix: () => undefined,
		fixChecks: () => undefined,
		fixComments: () => undefined,
		facts: { is: { refreshable: true } },
	};
}

describe("an open menu's rows follow admission", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		resetAdmission();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		document.body.innerHTML = "";
	});

	it("enables a row disabled as Running once its run settles, with no re-render from the parent", async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const target = ctx(() => held);
		runAction("pr.refresh", target);
		const entry = entryOf("pr.refresh", target);
		if (!entry) throw new Error("pr.refresh has no entry");

		await act(async () =>
			root.render(
				<Menu
					open
					label="Change request"
					trigger={<button type="button">More</button>}
					entries={[entry]}
				/>,
			),
		);
		const row = () => document.querySelector('[data-testid="menu-refresh"]');
		const why = () =>
			document.querySelector('[data-testid="menu-refresh-why"]');
		expect(row()?.hasAttribute("data-disabled")).toBe(true);
		expect(why()?.textContent).toBe("Running");

		await act(async () => {
			release();
			await new Promise((r) => setTimeout(r, 0));
		});

		expect(row()?.textContent).toBe("Refresh");
		expect(row()?.hasAttribute("data-disabled")).toBe(false);
		expect(why()).toBeNull();
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncidentCtx } from "../run/incident.actions";
import { resetAdmission } from "./admission";
import { Menu } from "./Menu";
import { entryOf, runAction } from "./registry";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

function ctx(investigateAgain: () => unknown): IncidentCtx {
	return {
		id: "inc-1",
		open: () => undefined,
		toggleDetails: () => undefined,
		detailsLabel: "Run details",
		allRuns: () => undefined,
		newConversation: () => undefined,
		resolve: () => undefined,
		note: () => undefined,
		statusUpdate: () => undefined,
		setSeverity: () => undefined,
		severity: "high",
		investigateAgain,
		merge: () => undefined,
		exportReport: () => undefined,
		openMerged: () => undefined,
		editCause: () => undefined,
		facts: { is: { canInvestigateAgain: true } },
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
		runAction("incident.investigateAgain", target);
		const entry = entryOf("incident.investigateAgain", target);
		if (!entry) throw new Error("incident.investigateAgain has no entry");

		await act(async () =>
			root.render(
				<Menu
					open
					label="Incident"
					trigger={<button type="button">More</button>}
					entries={[entry]}
				/>,
			),
		);
		const row = () =>
			document.querySelector('[data-testid="menu-investigateAgain"]');
		const why = () =>
			document.querySelector('[data-testid="menu-investigateAgain-why"]');
		expect(row()?.hasAttribute("data-disabled")).toBe(true);
		expect(why()?.textContent).toBe("Running");

		await act(async () => {
			release();
			await new Promise((r) => setTimeout(r, 0));
		});

		expect(row()?.textContent).toBe("Investigate again");
		expect(row()?.hasAttribute("data-disabled")).toBe(false);
		expect(why()).toBeNull();
	});
});

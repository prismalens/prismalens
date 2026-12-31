// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useFocusKeeper } from "./use-focus-keeper";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface Shown {
	rows?: string[];
	/** The row whose card stands open beside the list. */
	card?: string;
	menu?: boolean;
	dock?: string[];
	off?: boolean;
	box?: boolean;
}

function Page({ rows = [], card, menu, dock, off, box }: Shown) {
	useFocusKeeper();
	return (
		<>
			<button type="button" id="opener">
				Menu
			</button>
			{rows.map((id) => (
				<div key={id} data-row={id} data-card-open={card === id || undefined}>
					<a href={`#${id}`} id={id} data-list-row>
						{id}
					</a>
					<button type="button" id={`${id}-act`}>
						Act
					</button>
				</div>
			))}
			{card && (
				<div data-float="pop">
					<button type="button" id="approve">
						Approve
					</button>
				</div>
			)}
			{menu && (
				<div role="menu">
					<button type="button" id="item">
						Item
					</button>
				</div>
			)}
			<div data-testid="thread-page">
				{dock && (
					<div data-testid="ask-dock">
						{dock.map((id) => (
							<button type="button" key={id} id={id} disabled={off}>
								{id}
							</button>
						))}
					</div>
				)}
				{box && <textarea id="box" data-testid="composer-input" />}
			</div>
		</>
	);
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	// happy-dom lays nothing out; every element here is on screen.
	Element.prototype.getClientRects = () =>
		[{ width: 1 }] as unknown as DOMRectList;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	Reflect.deleteProperty(Element.prototype, "getClientRects");
});
const show = (p: Shown) => act(async () => root.render(<Page {...p} />));
const focus = (id: string) =>
	act(async () => document.getElementById(id)?.focus());
const settled = (ms = 120) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});
const at = () => document.activeElement?.id;

describe("focus never falls to the page", () => {
	it("goes to the row when a control in it goes", async () => {
		await show({ rows: ["a", "b", "c"] });
		await focus("b-act");
		await act(async () => document.getElementById("b-act")?.remove());
		await settled();
		expect(at()).toBe("b");
	});

	it("goes to the next row when its row leaves, and to the one before from the last", async () => {
		await show({ rows: ["a", "b", "c"] });
		await focus("b");
		await show({ rows: ["a", "c"] });
		await settled();
		expect(at()).toBe("c");
		await show({ rows: ["a"] });
		await settled();
		expect(at()).toBe("a");
	});

	it("goes to the row a card stood beside when the card closes, else to that row's neighbour", async () => {
		await show({ rows: ["a", "b", "c"], card: "b" });
		await focus("approve");
		await show({ rows: ["a", "b", "c"] });
		await settled();
		expect(at()).toBe("b");
		await show({ rows: ["a", "b", "c"], card: "b" });
		await focus("approve");
		await show({ rows: ["a", "c"] });
		await settled();
		expect(at()).toBe("c");
	});

	it("goes back to what opened a menu", async () => {
		await show({});
		await focus("opener");
		await show({ menu: true });
		await focus("item");
		await show({});
		await settled();
		expect(at()).toBe("opener");
	});

	it("goes to the next ask in the thread, waiting while the answer is out, and to the message box after the last", async () => {
		await show({ dock: ["one"] });
		await focus("one");
		await show({ dock: ["one"], off: true });
		await settled();
		expect(at()).toBe("one");
		await show({ dock: ["two"] });
		await settled();
		expect(at()).toBe("two");
		await show({ box: true });
		await settled();
		expect(at()).toBe("box");
	});

	it("stays out of the way of a person who left the row themselves", async () => {
		await show({ rows: ["a", "b"] });
		await focus("a");
		await act(async () => document.getElementById("a")?.blur());
		await settled();
		await show({ rows: ["b"] });
		await settled();
		expect(at()).toBe("");
	});
});

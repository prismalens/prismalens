// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Button } from "./button";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("Button", () => {
	it("draws the danger-fill variant with text-danger-fg and not text-accent-fg", async () => {
		await act(async () =>
			root.render(<Button variant="danger-fill">Delete</Button>),
		);
		const button = container.firstElementChild as HTMLElement;
		const classes = button.className.split(/\s+/);
		expect(classes).toContain("text-danger-fg");
		expect(classes).not.toContain("text-accent-fg");
	});

	it("hovers danger-fill with hover:bg-danger-hover and no oklch(from class", async () => {
		await act(async () =>
			root.render(<Button variant="danger-fill">Delete</Button>),
		);
		const button = container.firstElementChild as HTMLElement;
		const classes = button.className.split(/\s+/);
		expect(classes).toContain("hover:bg-danger-hover");
		expect(classes.filter((c) => c.includes("oklch(from"))).toEqual([]);
	});
});

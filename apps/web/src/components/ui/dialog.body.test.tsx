// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DialogBody } from "./dialog";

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

describe("DialogBody", () => {
	it("keeps the attributes and text it is given", async () => {
		await act(async () =>
			root.render(
				<DialogBody data-testid="body" className="extra" aria-label="Body">
					text
				</DialogBody>,
			),
		);
		const body = container.firstElementChild as HTMLElement;
		expect(body.getAttribute("data-testid")).toBe("body");
		expect(body.getAttribute("aria-label")).toBe("Body");
		expect(body.textContent).toBe("text");
	});
});

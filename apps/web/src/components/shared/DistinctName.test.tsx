// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DistinctName } from "./DistinctName";

describe("DistinctName", () => {
	it("keeps a long title's ending from a word boundary and its full text", () => {
		const name = "Add a function farewell(name) to src/greet.js that";
		const container = document.createElement("div");
		container.innerHTML = renderToStaticMarkup(<DistinctName name={name} />);

		const root = container.firstElementChild;
		expect(root?.textContent).toBe(name);
		expect(root?.children).toHaveLength(2);

		const head = root?.children[0]?.textContent ?? "";
		const tail = root?.children[1]?.textContent ?? "";
		expect(tail.trim()).toBe("src/greet.js that");
		expect(/\s$/.test(head) || /^\s/.test(tail)).toBe(true);
	});
});

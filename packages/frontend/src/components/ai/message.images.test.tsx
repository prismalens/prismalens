// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MessageResponse } from "./message";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

const draw = (md: string) =>
	act(() => root.render(<MessageResponse>{md}</MessageResponse>));

describe("pictures in agent prose", () => {
	it.each([
		[
			"a web address",
			"![Before and after](https://example.com/x.png)",
			"Before and after (image not shown)",
		],
		[
			"a relative path",
			"![Before and after](./shots/x.png)",
			"Before and after (image not shown)",
		],
		["no alt text", "![](https://example.com/x.png)", "Image not shown"],
	])("reads %s as words and draws no img element", (_case, md, words) => {
		draw(md);
		expect(host.querySelector("img")).toBeNull();
		expect(host.textContent).toBe(words);
	});
});

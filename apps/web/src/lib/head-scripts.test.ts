// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PRE_PAINT } from "./head-scripts";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

afterEach(() => {
	document.documentElement.removeAttribute("data-frameless");
	document.documentElement.removeAttribute("data-sidebar-hidden");
	document.head.innerHTML = "";
	document.body.innerHTML = "";
	localStorage.clear();
	window.history.replaceState(null, "", "/");
});

/** The boot frame's parts that app.css hides for the page as the pre-paint script left it. */
function hiddenAt(path: string): string[] {
	window.history.replaceState(null, "", path);
	new Function(PRE_PAINT)();
	document.body.innerHTML = `<div id="boot">${read("src/components/shell/boot-frame.html")}</div>`;
	const style = document.createElement("style");
	style.textContent = read("src/app.css");
	document.head.append(style);
	return Array.from(document.querySelectorAll("#boot *"))
		.filter((el) => getComputedStyle(el).display === "none")
		.map((el) => el.getAttribute("data-testid") ?? el.tagName);
}

describe("the boot frame before the app runs", () => {
	it.each(["/pair", "/_design"])("hides its bar and strip at %s", (path) => {
		expect(hiddenAt(path)).toEqual(["sidebar", "topbar"]);
	});

	it("hides only the bar when the person has hidden the sidebar", () => {
		localStorage.setItem("pl.layout", JSON.stringify({ sidebar: "hidden" }));
		expect(hiddenAt("/new")).toEqual(["sidebar"]);
	});

	it("hides nothing on an ordinary page", () => {
		expect(hiddenAt("/new")).toEqual([]);
	});
});

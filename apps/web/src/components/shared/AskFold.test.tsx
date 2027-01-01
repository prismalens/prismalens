// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AskFold } from "./AskFold";

let host: HTMLElement;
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

it.each([
	["fits both widths", 3, null, null],
	["is long only on a phone", 4, "phone", true],
	["is long on every width", 7, "all", false],
])("a text that %s folds where it is long", (_, lines, folds, phoneOnly) => {
	const text = Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n");
	act(() =>
		root.render(
			<AskFold text={text} wide={60}>
				<p>{text}</p>
			</AskFold>,
		),
	);
	const fold = host.querySelector('[data-testid="ask-fold"]');
	const toggle = fold?.querySelector("button");
	const expanded = () => toggle?.getAttribute("aria-expanded") ?? null;
	expect(fold?.getAttribute("data-folds") ?? null).toBe(folds);
	expect(toggle?.classList.contains("md:hidden") ?? null).toBe(phoneOnly);
	expect(host.textContent).toContain(text);
	expect(expanded()).toBe(folds && "false");
	act(() => toggle?.click());
	expect(expanded()).toBe(folds && "true");
});

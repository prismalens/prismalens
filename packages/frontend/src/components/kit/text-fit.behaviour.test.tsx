// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "./Text";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// @ts-expect-error Text requires an explicit overflow policy.
const missingOverflow = <Text>hello</Text>;
void missingOverflow;

describe("text-fit", () => {
	let host: HTMLDivElement;
	let root: Root;
	beforeEach(() => {
		vi.useFakeTimers();
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	});
	afterEach(() => {
		act(() => root.unmount());
		host.remove();
		vi.useRealTimers();
	});
	function render(overflow: "truncate" | "wrap") {
		act(() =>
			root.render(
				<Text overflow={overflow} className="extra" testId="sample">
					checkout-service
				</Text>,
			),
		);
		return host.querySelector("span") as HTMLSpanElement;
	}
	function hover(
		span: HTMLSpanElement,
		scrollWidth: number,
		clientWidth: number,
	) {
		Object.defineProperties(span, {
			scrollWidth: { value: scrollWidth },
			clientWidth: { value: clientWidth },
		});
		act(() => {
			span.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			vi.runAllTimers();
		});
	}
	it("@behaviour:text-fit#cut-shows-whole shows full text when cut", () => {
		const span = render("truncate");
		expect(span.getAttribute("data-full-text")).toBe("");
		expect(span.getAttribute("data-behaviour")).toBe("text-fit");
		expect(span.getAttribute("data-testid")).toBe("sample");
		hover(span, 100, 50);
		expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
			"checkout-service",
		);
	});
	it("@behaviour:text-fit#fits-no-hint keeps the hint closed when text fits", () => {
		const span = render("truncate");
		hover(span, 50, 50);
		expect(document.querySelector('[role="tooltip"]')).toBeNull();
	});
	it("@behaviour:text-fit#touch-wraps exposes the coarse pointer wrap classes", () => {
		const span = render("truncate");
		expect(span.className).toBe(
			"min-w-0 truncate pointer-coarse:whitespace-normal pointer-coarse:break-words extra",
		);
	});
	it("@behaviour:text-fit#wrap-breaks wraps long words without a hint", () => {
		const span = render("wrap");
		expect(span.className).toBe("min-w-0 break-words extra");
		expect(span.getAttribute("data-behaviour")).toBe("text-fit");
		expect(span.hasAttribute("data-full-text")).toBe(false);
		hover(span, 100, 50);
		expect(document.querySelector('[role="tooltip"]')).toBeNull();
	});
});

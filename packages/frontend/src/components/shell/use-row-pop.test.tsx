// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useRowPop } from "./use-row-pop";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
});

it("stays open while a popover hanging off the card scrolls, and closes when the list does", async () => {
	const { result } = await renderHookWithApp(() => useRowPop(true));
	act(() => {
		result.current.enter();
		vi.advanceTimersByTime(350);
	});
	expect(result.current.on).toBe(true);

	const hanging = document.createElement("div");
	hanging.setAttribute("data-radix-popper-content-wrapper", "");
	const input = document.createElement("code");
	hanging.append(input);
	const list = document.createElement("div");
	document.body.append(hanging, list);
	act(() => void input.dispatchEvent(new Event("scroll")));
	expect(result.current.on).toBe(true);
	act(() => void list.dispatchEvent(new Event("scroll")));
	expect(result.current.on).toBe(false);
});

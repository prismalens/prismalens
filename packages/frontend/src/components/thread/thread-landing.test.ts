// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, expect, it, vi } from "vitest";
import { openedBySend, wasOpenedBySend } from "./thread-landing";

const pointer = (coarse: boolean) =>
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: coarse && query === "(pointer: coarse)",
	}));
afterEach(() => vi.unstubAllGlobals());

it("a thread a send opened is known as that until another thread opens", () => {
	pointer(false);
	openedBySend("a");
	expect(wasOpenedBySend("a")).toBe(true);
	expect(wasOpenedBySend("b")).toBe(false);
	expect(wasOpenedBySend("a")).toBe(false);
});

it("on a touch screen a send marks nothing, so no keyboard comes up", () => {
	pointer(true);
	openedBySend("a");
	expect(wasOpenedBySend("a")).toBe(false);
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithAppSync } from "@/test/render";
import { Count, LEAVE_MS, Stay } from "./Stay";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const held = (app: ReturnType<typeof renderWithAppSync>) =>
	app.container.querySelector<HTMLElement>("span");

it("what is there from the start does not enter; what comes later fades in", async () => {
	const app = renderWithAppSync(<Stay show>1</Stay>);
	expect(held(app)?.className).toBe("flex min-w-0");
	const later = renderWithAppSync(<Stay show={false}>1</Stay>);
	expect(held(later)).toBeNull();
	await later.rerender(<Stay show>1</Stay>);
	expect(held(later)?.className).toBe("flex min-w-0 fade-come");
});

it("what leaves keeps what it last said, out of reach, for its fade alone", async () => {
	const app = renderWithAppSync(<Stay show>2 commands</Stay>);
	await app.rerender(<Stay show={false}>0 commands</Stay>);
	expect(held(app)?.textContent).toBe("2 commands");
	expect(held(app)?.inert).toBe(true);
	expect(held(app)?.className).toBe("flex min-w-0 fade-go");
	await act(async () => void vi.advanceTimersByTime(LEAVE_MS));
	expect(held(app)).toBeNull();
});

it("what comes back while it leaves stays", async () => {
	const app = renderWithAppSync(<Stay show>1</Stay>);
	await app.rerender(<Stay show={false}>1</Stay>);
	await app.rerender(<Stay show>1</Stay>);
	await act(async () => void vi.advanceTimersByTime(LEAVE_MS * 2));
	expect(held(app)?.textContent).toBe("1");
	expect(held(app)?.inert).toBe(false);
});

it("a count is read aloud whole, and only the digit that changed comes in", async () => {
	const app = renderWithAppSync(<Count>12%</Count>);
	const digits = () =>
		[...app.container.querySelectorAll("[aria-hidden] > span")].map((d) => [
			d.textContent,
			d.className,
		]);
	expect(digits()).toEqual([
		["1", ""],
		["2", ""],
		["%", ""],
	]);
	await app.rerender(<Count>14%</Count>);
	expect(app.container.querySelector(".sr-only")?.textContent).toBe("14%");
	expect(digits()).toEqual([
		["1", ""],
		["4", "digit-come"],
		["%", ""],
	]);
});

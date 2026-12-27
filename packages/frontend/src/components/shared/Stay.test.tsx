// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithAppSync } from "@/test/render";
import { Arrive, Count, Holds, LEAVE_MS, Stay, Swap } from "./Stay";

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

it("a count is one word to read, and only the digit that changed comes in", async () => {
	const app = renderWithAppSync(<Count>12%</Count>);
	const digits = () =>
		[...app.container.querySelectorAll("span > span")].map((d) => [
			d.textContent,
			d.className,
		]);
	expect(digits()).toEqual([
		["1", ""],
		["2", ""],
		["%", ""],
	]);
	await app.rerender(<Count>14%</Count>);
	expect(app.container.textContent).toBe("14%");
	expect(digits()).toEqual([
		["1", ""],
		["4", "digit-come"],
		["%", ""],
	]);
});

it("a mark gives way to the next in its place, and only the end of work pops", async () => {
	const marks = () =>
		[...app.container.querySelectorAll(".relative > span")].map((m) => [
			m.textContent,
			m.className,
		]);
	const app = renderWithAppSync(<Swap is="running">ring</Swap>);
	expect(marks()).toEqual([["ring", "flex"]]);
	await app.rerender(
		<Swap is="done" pop>
			tick
		</Swap>,
	);
	expect(marks()).toEqual([
		["ring", "fade-go absolute inset-0 flex"],
		["tick", "flex tick-pop"],
	]);
	await act(async () => void vi.advanceTimersByTime(LEAVE_MS));
	expect(marks()).toEqual([["tick", "flex tick-pop"]]);
	await app.rerender(<Swap is="running">ring</Swap>);
	expect(marks().at(-1)).toEqual(["ring", "flex fade-come"]);
});

it("rows that came with their holder do not enter; one that comes later does", async () => {
	const rows = (names: string[]) => (
		<Holds>
			{names.map((n) => (
				<Arrive key={n} data-row={n} />
			))}
		</Holds>
	);
	const app = renderWithAppSync(rows(["a", "b"]));
	await app.rerender(rows(["a", "b", "c"]));
	expect(
		[...app.container.querySelectorAll<HTMLElement>("[data-row]")].map((r) => [
			r.dataset.row,
			r.className,
		]),
	).toEqual([
		["a", ""],
		["b", ""],
		["c", "fade-come"],
	]);
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { useOpenBox } from "./open-box";

afterEach(() => {
	document.body.innerHTML = "";
});

const ROWS = ["details-place", "details-schedule", "details-machine"];
function box({ docked = true, rows = ROWS } = {}) {
	const dock = document.createElement("div");
	dock.dataset.testid = docked ? "details-dock" : "elsewhere";
	const card = document.createElement("div");
	card.dataset.testid = "details-card";
	for (const id of rows) {
		const row = document.createElement("div");
		row.dataset.testid = id;
		card.appendChild(row);
	}
	dock.appendChild(card);
	document.body.appendChild(dock);
}
const focused = () => (document.activeElement as HTMLElement).dataset.testid;

type Options = Parameters<typeof useOpenBox>[0];
type Box = ReturnType<typeof useOpenBox>;
function Probe({
	options,
	into,
}: {
	options: Options;
	into: { current: Box };
}) {
	into.current = useOpenBox(options);
	return null;
}

const mount = async (over: Partial<Options> = {}) => {
	const props: Options = {
		asked: undefined,
		ready: true,
		onLanded: vi.fn(),
		...over,
	};
	const result = { current: undefined as unknown as Box };
	const probe = () => <Probe options={{ ...props }} into={result} />;
	const app = await renderWithApp(probe());
	return { result, props, rerender: () => app.rerender(probe()) };
};

describe("useOpenBox", () => {
	it.each([
		["workspace", "details-place"],
		["scheduled", "details-schedule"],
		["machine", "details-machine"],
	] as const)(
		"focuses the docked box's row for %s without opening the button's box",
		async (section, row) => {
			box();
			const { result } = await mount();
			act(() => result.current.openBox(section));
			expect(focused()).toBe(row);
			expect(result.current.open).toBe(false);
		},
	);

	it("focuses the docked box itself when it has no row for the section", async () => {
		box({ rows: [] });
		const { result } = await mount();
		act(() => result.current.openBox("machine"));
		expect(focused()).toBe("details-card");
		expect(result.current.open).toBe(false);
	});

	it("opens the button's box when no box is docked", async () => {
		box({ docked: false });
		const { result } = await mount();
		act(() => result.current.openBox("workspace"));
		expect(result.current.open).toBe(true);
		expect(document.activeElement).toBe(document.body);
	});

	it("waits for the rows before it follows an address, then says so once", async () => {
		box();
		const { props, rerender } = await mount({
			asked: "machine",
			ready: false,
		});
		expect(document.activeElement).toBe(document.body);
		expect(props.onLanded).toHaveBeenCalledTimes(0);

		props.ready = true;
		await rerender();
		expect(focused()).toBe("details-machine");
		expect(props.onLanded).toHaveBeenCalledTimes(1);

		const later = vi.fn();
		const first = props.onLanded;
		props.onLanded = later;
		await rerender();
		expect(first).toHaveBeenCalledTimes(1);
		expect(later).toHaveBeenCalledTimes(0);
	});

	it("does nothing when the address asks for no box", async () => {
		box();
		const { result, props } = await mount();
		expect(document.activeElement).toBe(document.body);
		expect(result.current.open).toBe(false);
		expect(props.onLanded).toHaveBeenCalledTimes(0);
	});
});

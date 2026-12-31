// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { useOpenBox } from "./open-box";

const scrolled = vi.fn();
beforeEach(() => {
	scrolled.mockReset();
	Element.prototype.scrollIntoView = function (this: Element) {
		scrolled((this as HTMLElement).dataset.testid);
	};
});
afterEach(() => window.getSelection()?.removeAllRanges());

const out = { current: undefined as unknown as ReturnType<typeof useOpenBox> };
const onLanded = vi.fn();
function Page({
	asked,
	docked = true,
	rows = true,
	reading = false,
}: {
	asked?: "workspace" | "scheduled";
	docked?: boolean;
	rows?: boolean;
	/** One of the box's first reads is still out. */
	reading?: boolean;
}) {
	out.current = useOpenBox({ asked, docked, onLanded });
	return (
		<>
			<p id="words">Words a person copies</p>
			<input data-testid="message" />
			{rows && (
				<section data-testid="details-card" aria-busy={reading || undefined}>
					{!reading && (
						<>
							<div data-testid="details-place">Folder</div>
							<button type="button" data-testid="details-schedule">
								Schedule
							</button>
						</>
					)}
				</section>
			)}
		</>
	);
}
const focused = () => (document.activeElement as HTMLElement).dataset.testid;

describe("opening the box at a row", () => {
	it("gives the row focus when an address asks for it, then follows it only once", async () => {
		onLanded.mockReset();
		await renderWithApp(<Page asked="scheduled" />);
		expect(focused()).toBe("details-schedule");
		expect(scrolled.mock.calls).toEqual([["details-schedule"]]);
		expect(onLanded).toHaveBeenCalledTimes(1);
	});

	it("waits for a row whose own read is still out, then gives it focus", async () => {
		const app = await renderWithApp(<Page asked="scheduled" reading />);
		expect(scrolled).not.toHaveBeenCalled();
		await app.rerender(<Page asked="scheduled" />);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});
		expect(focused()).toBe("details-schedule");
	});

	it("only shows the row while text outside the box is selected", async () => {
		const app = await renderWithApp(<Page />);
		app.container
			.querySelector<HTMLElement>('[data-testid="message"]')
			?.focus();
		const words = app.container.querySelector("#words") as HTMLElement;
		window.getSelection()?.selectAllChildren(words);
		await act(async () => out.current.openBox("scheduled"));
		expect(scrolled.mock.calls).toEqual([["details-schedule"]]);
		expect(focused()).toBe("message");
	});

	it("opens the header's pop-up where the box isn't docked, and lands once its rows are drawn", async () => {
		const app = await renderWithApp(<Page docked={false} rows={false} />);
		await act(async () => out.current.openBox("workspace"));
		expect(out.current.open).toBe(true);
		await app.rerender(<Page docked={false} />);
		await act(async () => {
			out.current.onDrawn();
			await new Promise((r) => requestAnimationFrame(r));
		});
		expect(focused()).toBe("details-place");
	});

	it("closes the pop-up and keeps focus on the row when the box moves beside the thread", async () => {
		const app = await renderWithApp(<Page docked={false} rows={false} />);
		const frame = () =>
			act(async () => {
				await new Promise((r) => setTimeout(r, 50));
			});
		await act(async () => out.current.openBox("scheduled"));
		await app.rerender(<Page docked={false} />);
		await act(async () => out.current.onDrawn());
		await frame();
		expect(focused()).toBe("details-schedule");
		(document.activeElement as HTMLElement).blur();
		await app.rerender(<Page docked />);
		await frame();
		expect(out.current.open).toBe(false);
		expect(focused()).toBe("details-schedule");
	});
});

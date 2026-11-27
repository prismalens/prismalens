// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowserTab } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveView } from "./HostBrowserPane";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

const tab = {
	id: "t1",
	url: "https://example.com",
	title: "Example",
	owner: "human",
	busy: false,
	lastAction: null,
	generation: 1,
} as unknown as BrowserTab;

let container: HTMLDivElement;
let root: Root;
const onInput = vi.fn();

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	onInput.mockClear();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

/** A 1280×800 frame drawn into a 464×496 box: object-contain gives a 464×290 image at the top. */
async function renderInBox(box = { width: 464, height: 496 }) {
	await act(async () =>
		root.render(
			<LiveView
				tab={tab}
				frame={{ src: "data:image/jpeg;base64,", width: 1280, height: 800 }}
				flash={{ x: 640, y: 400, width: 128, height: 80 }}
				onControl={() => {}}
				onInput={onInput}
			/>,
		),
	);
	const img = container.querySelector("img") as HTMLImageElement;
	img.getBoundingClientRect = () =>
		({
			left: 100,
			top: 50,
			width: box.width,
			height: box.height,
			x: 100,
			y: 50,
		}) as DOMRect;
	Object.defineProperty(img, "clientWidth", { value: box.width });
	Object.defineProperty(img, "clientHeight", { value: box.height });
	return img;
}

describe("LiveView pointer mapping (audit §4 browser viewport)", () => {
	it("maps a click on the letterboxed frame to the page pixel under it", async () => {
		const img = await renderInBox();
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 100 + 232,
					clientY: 50 + 280,
					detail: 1,
				}),
			);
		});
		expect(onInput).toHaveBeenCalledTimes(1);
		const sent = onInput.mock.calls[0][0];
		expect(sent.kind).toBe("click");
		expect(sent.x).toBeCloseTo(640, 1);
		expect(sent.y).toBeCloseTo(772.41, 1);
		expect(sent.clicks).toBe(1);
	});

	it("sends nothing for a click or wheel in the empty strip below the frame", async () => {
		const img = await renderInBox();
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 100 + 232,
					clientY: 50 + 400,
					detail: 1,
				}),
			);
			img.dispatchEvent(
				new WheelEvent("wheel", {
					bubbles: true,
					clientX: 100 + 232,
					clientY: 50 + 400,
					deltaY: 40,
				}),
			);
		});
		expect(onInput).not.toHaveBeenCalled();
	});

	it("in a wide box the frame is centred: a click on it maps through, one in a side gutter sends nothing", async () => {
		// 1000×300: scale 0.375, a 480×300 image starting 260 px in.
		const img = await renderInBox({ width: 1000, height: 300 });
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 100 + 100,
					clientY: 50 + 150,
					detail: 1,
				}),
			);
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 100 + 500,
					clientY: 50 + 150,
					detail: 1,
				}),
			);
		});
		expect(onInput).toHaveBeenCalledTimes(1);
		const sent = onInput.mock.calls[0][0];
		expect([sent.kind, sent.x, sent.y]).toEqual(["click", 640, 400]);
	});

	it("draws the highlight over the same box the input maps to", async () => {
		await renderInBox();
		// Re-render so Flash reads the measured image.
		await act(async () =>
			root.render(
				<LiveView
					tab={tab}
					frame={{ src: "data:image/jpeg;base64,", width: 1280, height: 800 }}
					flash={{ x: 640, y: 400, width: 128, height: 80 }}
					onControl={() => {}}
					onInput={onInput}
				/>,
			),
		);
		const flash = container.querySelector(
			'[data-testid="browser-flash"]',
		) as HTMLElement;
		expect(flash.style.left).toBe("232px");
		expect(flash.style.top).toBe("145px");
		expect(flash.style.width).toBe("46.4px");
		expect(flash.style.height).toBe("29px");
	});
});

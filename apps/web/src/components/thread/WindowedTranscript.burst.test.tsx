// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, forwardRef, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(_props, ref) {
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => {},
			getItemSize: () => 40,
			viewportSize: 800,
		}));
		return null;
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW = 800;
const WIDTH = 600;

/** A press on the scrollbar, which starts where the rows' width ends. */
const pressBar = () =>
	Object.defineProperty(new Event("pointerdown"), "offsetX", {
		value: WIDTH + 4,
	});

const frame = () =>
	act(async () => {
		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => resolve()),
		);
	});

interface Scroller {
	el: HTMLElement;
	/** The rows' full height; a shorter list clamps the scroll, as a browser does. */
	resize: (height: number) => void;
	scrolled: () => void;
	render: (rows: string[]) => void;
}

/** Each case starts pinned to the end of an 1800 px list, scrolled to 1000. */
async function pinned(
	run: (s: Scroller, onFollow: ReturnType<typeof vi.fn>) => Promise<void>,
) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const onFollow = vi.fn();
	const win: TranscriptWindow = {
		hasBefore: false,
		hasAfter: false,
		edges: { before: "idle", after: "idle" },
		onBefore: () => {},
		onAfter: () => {},
		folded: new Map(),
		onUnfold: async () => {},
		target: null,
		messages: 1,
		onToTail: () => {},
		onFollow,
		connection: "idle",
		unsaved: 0,
		lost: 0,
	};
	const render = (rows: string[]) =>
		act(() =>
			root.render(
				<WindowedTranscript
					rows={rows.map((key, i) => ({
						key,
						at: `run:${i + 1}`,
						node: <p>{key}</p>,
					}))}
					win={win}
					live
				/>,
			),
		);
	try {
		render(["Prompt", "Step"]);
		const el = host.querySelector<HTMLElement>(
			'[data-testid="transcript-scroller"]',
		);
		if (!el) throw new Error("Transcript scroller did not render");
		let height = 1800;
		let top = 0;
		const clamp = (to: number) => Math.max(0, Math.min(to, height - VIEW));
		Object.defineProperties(el, {
			clientHeight: { get: () => VIEW },
			clientWidth: { get: () => WIDTH },
			scrollHeight: { get: () => height },
			scrollTop: {
				get: () => top,
				set: (to: number) => {
					top = clamp(to);
				},
			},
		});
		const scrolled = () => act(() => el.dispatchEvent(new Event("scroll")));
		await frame();
		el.scrollTop = height;
		scrolled();
		expect(el.scrollTop).toBe(1000);
		await run(
			{
				el,
				resize: (to) => {
					height = to;
					top = clamp(top);
				},
				scrolled: () => void scrolled(),
				render: (rows) => void render(rows),
			},
			onFollow,
		);
	} finally {
		act(() => root.unmount());
		host.remove();
	}
}

it("rows that shrink and grow again before their scroll event arrives keep the tail followed", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		// The last two steps fold into one shorter row, and the end is pinned at 700.
		resize(1500);
		render(["Prompt", "Steps"]);
		await frame();
		expect(el.scrollTop).toBe(700);
		// The next step is in before the browser reports the move from 1000 to 700.
		resize(2100);
		scrolled();
		render(["Prompt", "Steps", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([]);
		expect(el.scrollTop).toBe(1300);
	}));

it("rows measured on opening that nudge the view up as they grow keep the tail followed", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		// The list corrects its estimates: 12 px up, with 300 px more below.
		resize(2100);
		el.scrollTop = 988;
		scrolled();
		render(["Prompt", "Step", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([]);
		expect(el.scrollTop).toBe(1300);
	}));

it("a wheel up from where a pin just put the view leaves the tail", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		resize(2100);
		render(["Prompt", "Step", "Reply"]);
		await frame();
		expect(el.scrollTop).toBe(1300);
		// The browser reports the pin and the reader's 100 px as one scroll event.
		act(() => el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })));
		el.scrollTop = 1200;
		scrolled();
		resize(2400);
		render(["Prompt", "Step", "Reply", "More"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([[false]]);
		expect(el.scrollTop).toBe(1200);
	}));

it.each([
	{
		input: "a wheel up",
		event: () => new WheelEvent("wheel", { deltaY: -300 }),
		top: 700,
		calls: [[false]],
	},
	{
		input: "Page Up",
		event: () => new KeyboardEvent("keydown", { key: "PageUp" }),
		top: 700,
		calls: [[false]],
	},
	{
		input: "a wheel down",
		event: () => new WheelEvent("wheel", { deltaY: 300 }),
		top: 1300,
		calls: [],
	},
	{
		input: "a finger, which may be going down,",
		event: () => new Event("touchmove"),
		top: 1300,
		calls: [],
	},
	{
		input: "a click",
		event: () => new Event("pointerdown"),
		top: 1300,
		calls: [],
	},
])(
	"$input in the frame where rows shrink to the view's own end leaves later rows at $top",
	({ event, top, calls }) =>
		pinned(async ({ el, resize, scrolled, render }, onFollow) => {
			act(() => {
				el.dispatchEvent(event());
				window.dispatchEvent(new Event("pointerup"));
			});
			resize(1500);
			scrolled();
			expect(el.scrollTop).toBe(700);
			resize(2100);
			render(["Prompt", "Step", "Reply"]);
			await frame();
			expect(onFollow.mock.calls).toEqual(calls);
			expect(el.scrollTop).toBe(top);
		}),
);

it("a click just before rows shrink and grow under it keeps the tail followed", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		act(() => {
			el.dispatchEvent(new Event("pointerdown"));
			window.dispatchEvent(new Event("pointerup"));
		});
		resize(1500);
		resize(2100);
		expect(el.scrollTop).toBe(700);
		scrolled();
		render(["Prompt", "Steps", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([]);
		expect(el.scrollTop).toBe(1300);
	}));

it("a press in the transcript just before tall rows arrive keeps the tail followed", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		act(() => el.dispatchEvent(new Event("pointerdown")));
		resize(2100);
		scrolled();
		render(["Prompt", "Step", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([]);
		expect(el.scrollTop).toBe(1300);
	}));

it("a move up with no input in the transcript, as a held scrollbar or find in page makes, leaves the tail after a pin", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		resize(1500);
		render(["Prompt", "Steps"]);
		await frame();
		scrolled();
		el.scrollTop = 300;
		scrolled();
		resize(2100);
		render(["Prompt", "Steps", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([[false]]);
		expect(el.scrollTop).toBe(300);
	}));

it("a wheel in steps too small to count alone leaves the tail once the end is out of reach", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		act(() => el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
		resize(2100);
		el.scrollTop = 999;
		scrolled();
		render(["Prompt", "Step", "Reply"]);
		await frame();
		expect(onFollow.mock.calls).toEqual([[false]]);
		expect(el.scrollTop).toBe(999);
	}));

it.each([
	{ button: "still held", up: false, top: 940, calls: [[false]] },
	{ button: "let go", up: true, top: 1300, calls: [] },
])(
	"a 60 px move up two seconds after a press on the scrollbar, with the button $button, ends at $top",
	({ up, top, calls }) =>
		pinned(async ({ el, resize, scrolled, render }, onFollow) => {
			const now = vi.spyOn(Date, "now");
			try {
				const pressedAt = 1_000_000;
				now.mockReturnValue(pressedAt);
				act(() => {
					el.dispatchEvent(pressBar());
					if (up) window.dispatchEvent(new Event("pointerup"));
				});
				now.mockReturnValue(pressedAt + 2000);
				el.scrollTop = 940;
				scrolled();
				resize(2100);
				render(["Prompt", "Step", "Reply"]);
				await frame();
				expect(onFollow.mock.calls).toEqual(calls);
				expect(el.scrollTop).toBe(top);
			} finally {
				now.mockRestore();
			}
		}),
);

it("a scrollbar dragged up in the frame a new row arrives leaves the tail", () =>
	pinned(async ({ el, resize, scrolled, render }, onFollow) => {
		act(() => el.dispatchEvent(pressBar()));
		el.scrollTop = 700;
		resize(2100);
		render(["Prompt", "Step", "Reply"]);
		await frame();
		expect(el.scrollTop).toBe(700);
		scrolled();
		expect(onFollow.mock.calls).toEqual([[false]]);
		act(() => window.dispatchEvent(new Event("pointerup")));
		await frame();
		expect(el.scrollTop).toBe(700);
	}));

it.each([
	{ release: "pointerup", event: () => new Event("pointerup") },
	{
		release: "a move with no button down",
		event: () => new PointerEvent("pointermove", { buttons: 0 }),
	},
])(
	"a scrollbar held without a drag goes back to the end on $release",
	({ event }) =>
		pinned(async ({ el, resize, render }, onFollow) => {
			act(() => el.dispatchEvent(pressBar()));
			resize(2100);
			render(["Prompt", "Step", "Reply"]);
			await frame();
			expect(el.scrollTop).toBe(1000);
			act(() => window.dispatchEvent(event()));
			await frame();
			expect(onFollow.mock.calls).toEqual([]);
			expect(el.scrollTop).toBe(1300);
		}),
);

it.each([
	{
		input: "wheeling up",
		event: () => new WheelEvent("wheel", { deltaY: -100 }),
		calls: [[false]],
	},
	{
		input: "wheeling back down",
		event: () => new WheelEvent("wheel", { deltaY: 100 }),
		calls: [[false], [true]],
	},
	{
		input: "a finger, which may be going down",
		event: () => new Event("touchmove"),
		calls: [[false], [true]],
	},
])(
	"a view that reaches the end after leaving it, on $input, reports $calls",
	({ event, calls }) =>
		pinned(async ({ el, scrolled }, onFollow) => {
			act(() => el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })));
			el.scrollTop = 700;
			scrolled();
			act(() => el.dispatchEvent(event()));
			// An earlier page moves the view by its rows' height before the list has grown.
			el.scrollTop = 1800;
			scrolled();
			expect(el.scrollTop).toBe(1000);
			expect(onFollow.mock.calls).toEqual(calls);
		}),
);

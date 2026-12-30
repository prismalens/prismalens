// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type TranscriptRowNode,
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const win: TranscriptWindow = {
	hasBefore: false,
	hasAfter: false,
	edges: { before: "idle", after: "idle" },
	onBefore: () => {},
	onAfter: () => {},
	folded: new Map(),
	onUnfold: async () => {},
	target: null,
	messages: 0,
	onToTail: () => {},
	connection: "idle",
	unsaved: 0,
	lost: 0,
};

const row = (key: string, keep?: boolean): TranscriptRowNode => ({
	key,
	at: null,
	node: <li data-testid={`row-${key}`}>{key}</li>,
	...(keep ? { keep } : {}),
});

// A row virtua unmounts off screen cancels the requests it started, so a lead
// row loading its own data (a child's parent bar) stays mounted (#1101 cat 12).
describe("the windowed transcript's kept rows", () => {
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

	it("mounts a kept lead row with no viewport to render it in, and not an unkept row", () => {
		act(() =>
			root.render(
				<WindowedTranscript
					rows={[
						row("lead", true),
						...Array.from({ length: 40 }, (_, i) => row(`r${i}`)),
					]}
					win={win}
					live={false}
				/>,
			),
		);
		expect(host.querySelector('[data-testid="row-lead"]')?.textContent).toBe(
			"lead",
		);
		expect(host.querySelector('[data-testid="row-r39"]')).toBeNull();
	});

	const KEYS = ["a", "b", "c", "d", "e", "f"];
	// Without a viewport only kept rows mount, so dropping `keep` is a row going off screen.
	const show = (kept: string[], keys = KEYS) =>
		act(() =>
			root.render(
				<WindowedTranscript
					rows={keys.map((key) => ({
						...row(key, kept.includes(key)),
						node: (
							<li>
								<button type="button" id={`${key}-1`} />
								<button type="button" id={`${key}-2`} />
								{createPortal(
									<button type="button" id={`${key}-menu`} />,
									document.body,
								)}
							</li>
						),
					}))}
					win={win}
					live={false}
				/>,
			),
		);
	const button = (id: string) => {
		const el = document.getElementById(id);
		if (!el) throw new Error(`No button ${id}`);
		return el;
	};
	const focus = (el: HTMLElement) => act(() => el.focus());
	const mounted = () =>
		Array.from(
			host.querySelectorAll<HTMLElement>("[data-row]"),
			(r) => r.dataset.row,
		);

	it("keeps the row that holds focus mounted off screen with the same control focused, and the three rows on each side for Tab", () => {
		show(KEYS);
		const held = button("b-1");
		focus(held);
		show([]);
		expect(mounted()).toEqual(["a", "b", "c", "d", "e"]);
		expect(document.activeElement).toBe(held);
	});

	it("moves the kept row with focus, so passing through every row leaves only those by the last one mounted", () => {
		show(KEYS);
		for (const id of ["a-1", "b-1", "c-1", "d-1", "e-1", "f-1", "f-2"])
			focus(button(id));
		const held = button("f-2");
		show([]);
		expect(mounted()).toEqual(["c", "d", "e", "f"]);
		expect(document.activeElement).toBe(held);
		focus(button("f-1"));
		expect(mounted()).toEqual(["c", "d", "e", "f"]);
	});

	it("still has the next row drawn when the browser moves focus from the kept row to it", () => {
		show(KEYS);
		const held = button("b-1");
		focus(held);
		show([]);
		const next = button("a-2");
		// The browser reports the blur, and React draws, before it focuses the next control;
		// until then nothing but the page is active.
		const active = vi
			.spyOn(document, "activeElement", "get")
			.mockReturnValue(document.body);
		act(() => {
			held.dispatchEvent(
				new FocusEvent("focusout", { bubbles: true, relatedTarget: next }),
			);
		});
		active.mockRestore();
		expect(next.isConnected).toBe(true);
		focus(next);
		expect(mounted()).toEqual(["a", "b", "c", "d"]);
		expect(document.activeElement).toBe(next);
	});

	it("lets the row go once focus leaves the transcript", () => {
		show(KEYS);
		focus(button("b-1"));
		show([]);
		const composer = document.createElement("textarea");
		host.append(composer);
		focus(composer);
		expect(mounted()).toEqual([]);
		expect(document.activeElement).toBe(composer);
	});

	it("keeps the row while another app window has the keyboard", () => {
		show(KEYS);
		const held = button("b-1");
		focus(held);
		show([]);
		// The browser blurs the control but leaves it the document's active element.
		act(() => {
			held.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		expect(mounted()).toEqual(["a", "b", "c", "d", "e"]);
		expect(document.activeElement).toBe(held);
	});

	it("keeps the row whose menu, drawn outside the transcript, holds focus", () => {
		show(KEYS);
		focus(button("b-1"));
		focus(button("b-menu"));
		const menu = button("b-menu");
		show([]);
		expect(mounted()).toEqual(["a", "b", "c", "d", "e"]);
		expect(document.activeElement).toBe(menu);
	});

	it("does not keep a row that left the record while focused when it comes back", () => {
		show(KEYS);
		focus(button("b-1"));
		show([], ["a", "c", "d", "e", "f"]);
		show([]);
		expect(mounted()).toEqual([]);
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { useAppCommand } from "@/lib/app-commands";
import { takeComposeText } from "@/lib/compose-pending";
import { EARLY_KEYS_SCRIPT, takeEarlyKeys } from "@/lib/early-keys";
import { setRemaps } from "@/lib/shortcuts";
import { useAppKeys, useGlobalShortcuts } from "./app-keys";
import { listenKeys } from "./use-global-shortcuts";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

type Early = { k: string; t: number; p: string; a?: boolean };
type Win = Window & { __plEarlyKeys?: Early[] | null };
const early = (k: string, agoMs = 0, p = location.pathname): Early => ({
	k,
	t: Date.now() - agoMs,
	p,
});
const win = window as Win;

let container: HTMLDivElement;
let root: Root;
const onHelp = vi.fn();

function Probe() {
	useGlobalShortcuts(onHelp);
	return null;
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	onHelp.mockReset();
	navigate.mockReset();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	win.__plEarlyKeys = undefined;
});

function installEarlyKeys() {
	const registrations = vi.spyOn(window, "addEventListener");
	try {
		new Function(EARLY_KEYS_SCRIPT)();
		for (const [type, listener, options] of registrations.mock.calls) {
			onTestFinished(() => window.removeEventListener(type, listener, options));
		}
	} finally {
		registrations.mockRestore();
	}
}

describe("keys pressed before the app is ready (#1020)", () => {
	// A modified key is kept with its modifiers since the key listeners mount after first content.
	it("the pre-paint script keeps keys and Ctrl K with its modifier, but not keys typed into a field", () => {
		installEarlyKeys();
		document.body.dispatchEvent(
			new KeyboardEvent("keydown", { key: "c", bubbles: true }),
		);
		document.body.dispatchEvent(
			new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
		);
		const field = document.createElement("input");
		document.body.appendChild(field);
		field.dispatchEvent(
			new KeyboardEvent("keydown", { key: "x", bubbles: true }),
		);
		field.remove();
		expect(takeEarlyKeys().map((e) => [e.k, !!e.c])).toEqual([
			["c", false],
			["k", true],
		]);
		expect(takeEarlyKeys()).toEqual([]);
		document.body.dispatchEvent(
			new KeyboardEvent("keydown", { key: "c", bubbles: true }),
		);
		expect(win.__plEarlyKeys).toBeNull();
	});

	it("an early ? opens help once the shortcuts mount", async () => {
		win.__plEarlyKeys = [early("?")];
		await act(async () => root.render(createElement(Probe)));
		expect(onHelp).toHaveBeenCalledTimes(1);
		expect(win.__plEarlyKeys).toBeNull();
	});

	it("an early Alt+H opens Home once the shortcuts mount", async () => {
		win.__plEarlyKeys = [{ ...early("h", 100), a: true }];
		await act(async () => root.render(createElement(Probe)));
		expect(navigate).toHaveBeenCalledWith({ to: "/new" });
	});

	// Letters always type (#1101): the old `g` chords are gone.
	it("an early g then a moves nowhere", async () => {
		win.__plEarlyKeys = [early("g", 200), early("a", 100)];
		await act(async () => root.render(createElement(Probe)));
		expect(navigate).not.toHaveBeenCalled();
	});

	it("drops keys pressed on another page", async () => {
		win.__plEarlyKeys = [early("?", 100, "/elsewhere")];
		await act(async () => root.render(createElement(Probe)));
		expect(onHelp).not.toHaveBeenCalled();
	});

	it("drops keys when a field has focus or a dialog is open at replay", async () => {
		const field = document.createElement("input");
		document.body.appendChild(field);
		field.focus();
		win.__plEarlyKeys = [early("?")];
		await act(async () => root.render(createElement(Probe)));
		expect(onHelp).not.toHaveBeenCalled();
		field.remove();
		await act(async () => root.unmount());
		root = createRoot(container);

		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		document.body.appendChild(dialog);
		win.__plEarlyKeys = [early("?")];
		await act(async () => root.render(createElement(Probe)));
		expect(onHelp).not.toHaveBeenCalled();
		dialog.remove();
	});

	const openList = () => {
		const list = document.createElement("div");
		list.setAttribute("role", "listbox");
		const option = document.createElement("div");
		option.setAttribute("role", "option");
		list.append(option);
		document.body.append(list);
		return { option, close: () => list.remove() };
	};
	const press = (target: Element, key: string) =>
		target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

	it("a help key typed into an open list before the shortcuts mounted stays the list's, never opens help (#1154)", async () => {
		installEarlyKeys();
		const list = openList();
		press(list.option, "?");
		list.close();
		await act(async () => root.render(createElement(Probe)));
		expect(onHelp).not.toHaveBeenCalled();
	});

	it("a help key typed outside a list is dropped at replay when a list is open by then (#1154)", async () => {
		installEarlyKeys();
		press(document.body, "?");
		const list = openList();
		await act(async () => root.render(createElement(Probe)));
		list.close();
		expect(onHelp).not.toHaveBeenCalled();
	});

	it("keeps a letter pressed on the page but not one pressed on a focused list row (#1193 bar 1.8)", () => {
		installEarlyKeys();
		const row = document.createElement("a");
		row.setAttribute("data-list-row", "");
		document.body.appendChild(row);
		press(row, "j");
		press(document.body, "q");
		row.remove();
		expect(win.__plEarlyKeys?.map((key) => key.k)).toEqual(["q"]);
	});

	it("keeps a letter pressed on a focused control inside a surface", () => {
		installEarlyKeys();
		const surface = document.createElement("div");
		surface.setAttribute("data-surface", "files");
		const button = document.createElement("button");
		surface.appendChild(button);
		document.body.appendChild(surface);
		button.focus();
		expect(document.activeElement).toBe(button);
		press(button, "c");
		try {
			expect(takeEarlyKeys().map((key) => key.k)).toEqual(["c"]);
		} finally {
			surface.remove();
		}
	});

	it("leaves plain keys on an application surface or its child to it, keeping page typing and Ctrl K", () => {
		const before = location.pathname;
		window.history.pushState({}, "", "/threads/t1");
		const surface = document.createElement("div");
		surface.setAttribute("role", "application");
		const received: string[] = [];
		surface.addEventListener("keydown", (event) => received.push(event.key));
		const child = document.createElement("div");
		surface.appendChild(child);
		document.body.appendChild(surface);
		try {
			installEarlyKeys();
			press(surface, "a");
			press(child, "b");
			expect(received).toEqual(["a", "b"]);
			press(document.body, "q");
			child.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "k",
					ctrlKey: true,
					bubbles: true,
				}),
			);
			const kept = takeEarlyKeys().map((e) => `${e.c ? "Ctrl+" : ""}${e.k}`);
			expect(kept).toEqual(["q", "Ctrl+k"]);
		} finally {
			surface.remove();
			window.history.pushState({}, "", before);
		}
	});

	it("keys pressed after mounting are handled once, not replayed", async () => {
		await act(async () => root.render(createElement(Probe)));
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "?" }));
		expect(onHelp).toHaveBeenCalledTimes(1);
	});

	it("leaves a help key typed in an open list to its typeahead", async () => {
		await act(async () => root.render(createElement(Probe)));
		const list = document.createElement("div");
		list.setAttribute("role", "listbox");
		const option = document.createElement("div");
		option.setAttribute("role", "option");
		list.append(option);
		document.body.append(list);
		option.dispatchEvent(
			new KeyboardEvent("keydown", { key: "?", bubbles: true }),
		);
		list.remove();
		expect(onHelp).not.toHaveBeenCalled();
	});
});

describe("the shortcut runner's one key listener (L6)", () => {
	it("calls a target's handlers in subscription order, and stops calling one once it unsubscribes", () => {
		const seen: string[] = [];
		const offA = listenKeys(() => seen.push("a"));
		const offB = listenKeys(() => seen.push("b"));
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
		offA();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
		offB();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
		expect(seen).toEqual(["a", "b", "b"]);
	});

	it("keeps an element's handlers to keys aimed at that element", () => {
		const el = document.createElement("div");
		document.body.append(el);
		const seen: string[] = [];
		const off = listenKeys((e) => seen.push(e.key), { target: el });
		el.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		off();
		el.remove();
		expect(seen).toEqual(["Escape"]);
	});

	it("runs an app key's command, but not a plain one while typing", async () => {
		const fold = vi.fn();
		function Keys() {
			useAppKeys();
			useAppCommand("foldSidebar", fold);
			return null;
		}
		await act(async () => root.render(createElement(Keys)));
		const input = document.createElement("input");
		document.body.append(input);
		input.dispatchEvent(
			new KeyboardEvent("keydown", { key: "[", bubbles: true }),
		);
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
		input.remove();
		expect(fold).toHaveBeenCalledTimes(1);
	});
});

describe("type to compose and a focused control's own keys (#1193 bar 14.6)", () => {
	it("leaves a letter pressed on a focused slider to the slider, never typed into the message box", async () => {
		history.replaceState(null, "", "/threads/t1");
		await act(async () => root.render(createElement(Probe)));
		const rail = document.createElement("div");
		rail.setAttribute("role", "slider");
		rail.tabIndex = 0;
		const got: string[] = [];
		rail.addEventListener("keydown", (e) => {
			got.push(e.key);
			e.preventDefault();
		});
		document.body.appendChild(rail);
		rail.focus();

		const e = new KeyboardEvent("keydown", {
			key: "f",
			bubbles: true,
			cancelable: true,
		});
		rail.dispatchEvent(e);
		const boxed: string[] = [];
		takeComposeText((text) => boxed.push(text))();
		rail.remove();
		history.replaceState(null, "", "/");

		expect([got, boxed]).toEqual([["f"], []]);
	});

	it("leaves a focused slider a plain key that an app or a go shortcut is remapped to", async () => {
		const fold = vi.fn();
		function Keys() {
			useGlobalShortcuts(onHelp);
			useAppCommand("foldSidebar", fold);
			return null;
		}
		setRemaps({ "app.foldSidebar": "F", "go.home": "H" });
		onTestFinished(() => setRemaps({}));
		await act(async () => root.render(createElement(Keys)));
		const rail = document.createElement("div");
		rail.setAttribute("role", "slider");
		rail.tabIndex = 0;
		const got: string[] = [];
		rail.addEventListener("keydown", (e) => got.push(e.key));
		document.body.appendChild(rail);
		rail.focus();

		for (const key of ["f", "h"])
			rail.dispatchEvent(
				new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
			);
		rail.remove();

		expect([got, fold.mock.calls.length, navigate.mock.calls]).toEqual([
			["f", "h"],
			0,
			[],
		]);
	});
});

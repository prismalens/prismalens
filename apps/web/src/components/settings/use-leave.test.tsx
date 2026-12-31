// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { useLastWorkingPage, useLeave } from "./use-leave";

/** Set by a test whose working page puts the focus in its own box as it mounts. */
let pageTakesFocus = false;
const added: HTMLElement[] = [];

beforeEach(() => {
	sessionStorage.clear();
	pageTakesFocus = false;
});
afterEach(() => {
	for (const el of added.splice(0)) el.remove();
});

function Working() {
	const box = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		if (pageTakesFocus) box.current?.focus();
	}, []);
	return <textarea ref={box} aria-label="Message" />;
}

function Managing() {
	useLeave();
	return <input aria-label="Filter" />;
}

async function settle() {
	for (let i = 0; i < 5; i++)
		await act(async () => {
			await new Promise((r) => setTimeout(r, 5));
		});
}

async function app(start: string) {
	const root = createRootRoute({
		component: function Shell() {
			useLastWorkingPage();
			return <Outlet />;
		},
	});
	const page = (path: string, component: () => React.ReactNode) =>
		createRoute({ getParentRoute: () => root, path, component });
	const router = createRouter({
		routeTree: root.addChildren([
			page("/new", Working),
			page("/threads/$id", Working),
			page("/settings", Managing),
		]),
		history: createMemoryHistory({ initialEntries: [start] }),
	});
	await renderWithApp(<RouterProvider router={router} />);
	await settle();
	const go = async (href: string) => {
		await act(async () => router.history.push(href));
		await settle();
	};
	const pressEscape = async (target: EventTarget = document.body) => {
		await act(async () => {
			target.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await settle();
	};
	const where = () => ({
		href: router.state.location.href,
		at: router.state.location.state.__TSR_index,
		length: router.history.length,
	});
	return { router, go, pressEscape, where };
}

/** A control that outlives the page change, as the hidden sidebar's buttons do. */
function opener() {
	const button = document.createElement("button");
	button.textContent = "Settings";
	document.body.appendChild(button);
	added.push(button);
	button.focus();
	return button;
}

/** The hidden sidebar loses the focus in a browser; happy-dom needs telling. */
const drop = () => (document.activeElement as HTMLElement).blur();

describe("leaving a managing page", () => {
	it("goes back in history to the working page and its search, adding no entry", async () => {
		const a = await app("/new");
		await a.go("/threads/t1?file=src%2Fapp.ts");
		await a.go("/settings?tab=general");
		await a.go("/settings?tab=models");
		expect(a.where()).toEqual({
			href: "/settings?tab=models",
			at: 3,
			length: 4,
		});
		await a.pressEscape();
		expect(a.where()).toEqual({
			href: "/threads/t1?file=src%2Fapp.ts",
			at: 1,
			length: 4,
		});
	});

	it("goes to the thread, not a Settings page, when the browser's Back and a pick took the thread's step", async () => {
		const a = await app("/settings?tab=general");
		await a.go("/threads/t1");
		await act(async () => a.router.history.back());
		await settle();
		expect(a.where().href).toBe("/settings?tab=general");
		await a.go("/settings?tab=models");
		await a.go("/settings?tab=usage");
		await a.pressEscape();
		expect(a.where()).toEqual({ href: "/threads/t1", at: 3, length: 4 });
	});

	it("goes to /new when Settings was opened first", async () => {
		const a = await app("/settings?tab=general");
		await a.pressEscape();
		expect(a.where().href).toBe("/new");
	});

	it("leaves on Escape from the managing page itself", async () => {
		const a = await app("/threads/t1");
		await a.go("/settings");
		await a.pressEscape();
		expect(a.where().href).toBe("/threads/t1");
	});

	it("stays on an Escape pressed inside an input", async () => {
		const a = await app("/threads/t1");
		await a.go("/settings");
		const input = document.querySelector('[aria-label="Filter"]');
		expect(input?.tagName).toBe("INPUT");
		await a.pressEscape(input as Element);
		expect(a.where().href).toBe("/settings");
	});

	it("stays on an Escape something else already prevented", async () => {
		const a = await app("/threads/t1");
		await a.go("/settings");
		const taken = (e: Event) => e.preventDefault();
		document.body.addEventListener("keydown", taken);
		await a.pressEscape();
		document.body.removeEventListener("keydown", taken);
		expect(a.where().href).toBe("/settings");
	});
});

describe("focus after leaving", () => {
	it("returns to the button that had it when Settings opened", async () => {
		const a = await app("/threads/t1");
		const button = opener();
		await a.go("/settings");
		drop();
		await a.pressEscape();
		expect(a.where().href).toBe("/threads/t1");
		expect(document.activeElement).toBe(button);
	});

	it("stays where the working page put it", async () => {
		const a = await app("/threads/t1");
		opener();
		await a.go("/settings");
		drop();
		pageTakesFocus = true;
		await a.pressEscape();
		expect(document.activeElement?.getAttribute("aria-label")).toBe("Message");
	});

	it("is not moved, and nothing throws, when that button is gone", async () => {
		const errors: unknown[] = [];
		const note = (e: ErrorEvent) => errors.push(e.error);
		window.addEventListener("error", note);
		const a = await app("/threads/t1");
		const other = opener();
		other.textContent = "Another";
		const button = opener();
		await a.go("/settings");
		button.remove();
		drop();
		await a.pressEscape();
		window.removeEventListener("error", note);
		expect(a.where().href).toBe("/threads/t1");
		expect(document.activeElement).toBe(document.body);
		expect(errors).toEqual([]);
	});
});

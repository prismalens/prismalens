// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReconnectLine } from "./ReconnectLine";

const state = {
	pathname: "/new",
	lost: 1_000 as number | null,
	now: 60_000,
	pending: [] as unknown[][],
};

vi.mock("@tanstack/react-router", () => ({
	useLocation: (o: { select: (l: { pathname: string }) => unknown }) =>
		o.select({ pathname: state.pathname }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useIsFetching: ({ predicate }: { predicate: (q: unknown) => boolean }) =>
		state.pending.filter((queryKey) =>
			predicate({ queryKey, state: { status: "pending" } }),
		).length,
}));
vi.mock("@/hooks/use-now", () => ({ useNow: () => state.now }));
vi.mock("@/lib/api/live-refresh", () => ({
	useStreamStatus: () => ({ connected: false, lostAt: 1_000, ever: true }),
	lineAsOf: () => state.lost,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	Object.assign(state, {
		pathname: "/new",
		lost: 1_000,
		now: 60_000,
		pending: [],
	});
	act(() => root.unmount());
	container.remove();
});

describe("ReconnectLine on pages that run no stream (#1239)", () => {
	// /pair runs no stream, so a never-connected status shows "reconnecting" after 10 s there.
	it.each(["/pair"])("shows no line on %s while the stream is down", (path) => {
		state.pathname = path;
		act(() => root.render(<ReconnectLine />));
		expect(container.querySelector('[data-testid="reconnect-line"]')).toBe(
			null,
		);
		expect(document.documentElement.hasAttribute("data-reconnecting")).toBe(
			false,
		);
	});

	it("shows the line on /new while the stream is down", () => {
		state.pathname = "/new";
		act(() => root.render(<ReconnectLine />));
		expect(
			container.querySelector('[data-testid="reconnect-line"]')?.tagName,
		).toBe("DIV");
	});
});

const line = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const draw = () => act(() => root.render(<ReconnectLine />));

describe("what the page says about its connection floats over it", () => {
	it("moves nothing: no frame offset is set while the line shows, and it takes no pointer", () => {
		draw();
		expect(line("reconnect-line")?.classList.contains("fixed")).toBe(true);
		expect(
			line("reconnect-line")?.classList.contains("pointer-events-none"),
		).toBe(true);
		expect(
			document.documentElement.style.getPropertyValue("--reconnect-h"),
		).toBe("");
	});

	it("says a slow link is still loading once threads have been awaited for 3 s", () => {
		Object.assign(state, {
			lost: null,
			pending: [[["threads", "feed"], { type: "infinite" }]],
		});
		draw();
		state.now = 62_999;
		draw();
		expect(line("slow-line")).toBeNull();
		state.now = 63_000;
		draw();
		expect(line("slow-line")?.textContent).toBe(
			"Slow connection, still loading",
		);
		state.pending = [];
		draw();
		expect(line("slow-line")).toBeNull();
	});

	it("leaves a slow read of anything else unsaid", () => {
		Object.assign(state, {
			lost: null,
			pending: [[["repositories", "list"], {}]],
		});
		draw();
		state.now = 70_000;
		draw();
		expect(line("slow-line")).toBeNull();
	});
});

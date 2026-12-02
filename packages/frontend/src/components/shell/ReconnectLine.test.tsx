// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReconnectLine } from "./ReconnectLine";

const state = { pathname: "/new" };

vi.mock("@tanstack/react-router", () => ({
	useLocation: (o: { select: (l: { pathname: string }) => unknown }) =>
		o.select({ pathname: state.pathname }),
}));
vi.mock("@/hooks/use-now", () => ({ useNow: () => 60_000 }));
vi.mock("@/lib/api/live-refresh", () => ({
	useStreamStatus: () => ({ connected: false, lostAt: 1_000, ever: true }),
	lineAsOf: () => 1_000,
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

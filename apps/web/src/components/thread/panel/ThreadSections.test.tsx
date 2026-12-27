// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadLinks } from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StartedSection } from "./ThreadSections";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		...props
	}: {
		children: ReactNode;
		to?: string;
		params?: Record<string, string>;
	}) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

// The roster reads each child's status from the server; these rows fall back to their own.
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadStatuses: () => ({ data: undefined }),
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

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const LINKS = (over: Partial<ThreadLinks> = {}): ThreadLinks => ({
	startedBy: null,
	started: [],
	allowance: null,
	chainId: "t1",
	limits: {
		agentsStartThreads: "ask",
		perStarter: 4,
		total: 10,
		turnsPerDay: 200,
		pairPerDay: 20,
	},
	...over,
});

// fd1fac924 replaced the indented tree with who started it and a flat started list.
describe("StartedSection (#1101 cat 10)", () => {
	it("links the starter with its started-by mark, and lists the started threads flat", async () => {
		const links = LINKS({
			startedBy: {
				id: "s1",
				title: "Checkout 502s",
				link: "/threads/s1",
				state: "running",
				unread: 0,
				via: "agent",
			},
			started: [
				{
					id: "a",
					title: "Check the pool",
					link: "/threads/a",
					state: "running",
					unread: 2,
				},
				{
					id: "b",
					title: "Bisect",
					link: "/threads/b",
					state: "answered",
					unread: 0,
				},
			],
		});
		await act(async () => {
			root.render(<StartedSection links={links} />);
		});
		const by = container.querySelector(
			'[data-testid="thread-links-started-by"]',
		);
		expect(by?.textContent).toContain("Checkout 502s");
		expect(
			by
				?.querySelector('[data-testid="mark-started-by"]')
				?.getAttribute("aria-label"),
		).toBe("Started by Checkout 502s");
		expect(
			Array.from(container.querySelectorAll('[data-testid="started-row"]')).map(
				(r) => r.getAttribute("data-state"),
			),
		).toEqual(["running"]);
		expect(
			container.querySelector('[data-testid="thread-tree-node"]'),
		).toBeNull();
	});
});

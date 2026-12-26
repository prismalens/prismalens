// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ListNode } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { ListRow } from "./ListRow";

vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

async function draw(info: ListNode["info"], leaving = false) {
	const thread = {
		id: "t1",
		title: "Check replica lag",
		status: "running",
		kind: "chat",
		createdAt: ago(40),
		startedAt: ago(34),
		lastActivityAt: ago(12),
		settledAt: null,
		unseen: false,
		projectName: null,
		section: "working",
		state: info,
	} as unknown as ThreadRow;
	const root = createRootRoute({
		component: () => (
			<ListRow
				node={{ id: "t1", thread, info, at: NOW } as unknown as ListNode}
				now={NOW}
				on={false}
				askId={null}
				askCount={0}
				answering={false}
				onAnswering={() => {}}
				leaving={leaving}
			/>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await renderWithApp(<RouterProvider router={router} />);
	return router;
}
const mark = () =>
	document.querySelector<HTMLElement>(
		'[data-testid="thread-row-wrap"] [data-fact="status"]',
	);
const shape = () => mark()?.querySelector("svg")?.getAttribute("class") ?? "";

describe("a Working thread that has gone quiet", () => {
	it("wears the moon in the ring's place, named with how long", async () => {
		await draw({ status: "working", quietSince: ago(12) });
		expect(shape()).toContain("lucide-moon");
		expect(mark()?.getAttribute("aria-label")).toBe(
			"Working, quiet for 12 min",
		);
	});

	it("says how long in a tip on the moon", async () => {
		await draw({ status: "working", quietSince: ago(12) });
		await act(async () => {
			mark()?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			await new Promise((r) => setTimeout(r, 450));
		});
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
			"Working, quiet for 12 min",
		);
	});

	it("shows the tip alone on the moon, and the row's card once the pointer moves along the row", async () => {
		await draw({ status: "working", quietSince: ago(12) });
		const row = document.querySelector<HTMLElement>(
			'[data-testid="thread-row"]',
		);
		const card = () => document.querySelector('[data-testid="row-rest-card"]');
		// React reads enter and leave from `pointerover` and `pointerout`.
		const cross = (from: Element | null, to: Element | null, ms = 600) =>
			act(async () => {
				for (const [type, at, other] of [
					["pointerout", from, to],
					["pointerover", to, from],
				] as const)
					at?.dispatchEvent(
						new PointerEvent(type, {
							bubbles: true,
							pointerType: "mouse",
							relatedTarget: other,
						}),
					);
				await new Promise((r) => setTimeout(r, ms));
			});
		const tip = () =>
			document.querySelector('[role="tooltip"]')?.textContent ?? null;
		// The tip's own wait below runs past the moment the card would open.
		await cross(document.body, mark(), 100);
		await act(async () => {
			mark()?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			await new Promise((r) => setTimeout(r, 450));
		});
		expect(tip()).toBe("Working, quiet for 12 min");
		expect(card()).toBeNull();
		await cross(mark(), row);
		await vi.waitFor(() => expect(card()).not.toBeNull());
		expect(tip()).toBeNull();
	});

	it("opens the thread when the moon is pressed", async () => {
		const router = await draw({ status: "working", quietSince: ago(12) });
		await act(async () => mark()?.querySelector("a")?.click());
		expect(router.state.location.pathname).toBe("/threads/t1");
	});

	it("keeps the ring while events arrive", async () => {
		await draw({ status: "working" });
		expect(shape().split(" ")[0]).toBe("ring-spin");
		expect(mark()?.getAttribute("aria-label")).toBe("Working");
	});

	it("wears Settled's mark, not the moon, once settled", async () => {
		await draw({ status: "working", quietSince: ago(12) }, true);
		expect(shape()).toContain("lucide-check-check");
		expect(mark()?.getAttribute("aria-label")).toBe("Settled");
	});
});

describe("the card a resting pointer opened", () => {
	it("stays while focus lands elsewhere, and closes when the pointer leaves the row", async () => {
		await draw({ status: "working" });
		// Looked up each time: the row remounts once its menu's code loads.
		const row = () => document.querySelector('[data-testid="thread-row"]');
		const card = () => document.querySelector('[data-testid="row-rest-card"]');
		const over = (type: string, at: Element | null, other: Element | null) =>
			act(async () => {
				at?.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerType: "mouse",
						relatedTarget: other,
					}),
				);
			});
		const field = document.body.appendChild(document.createElement("input"));
		try {
			await over("pointerover", row(), document.body);
			// The card's own wait and the load of its code run inside `act`, with no pause between two of
			// them: an update in that pause would be a warning, which fails CI.
			for (let i = 0; i < 40 && !card(); i++)
				await act(() => new Promise((r) => setTimeout(r, 100)));
			expect(card()).not.toBeNull();
			// The message box takes focus by itself once a page has loaded.
			await act(async () => {
				field.focus();
				await new Promise((r) => setTimeout(r, 50));
			});
			expect(document.activeElement).toBe(field);
			expect(card()).not.toBeNull();
			await over("pointerout", row(), document.body);
			expect(card()).toBeNull();
		} finally {
			field.remove();
		}
	});
});

describe("a thread with no project", () => {
	it("leads its second line with the no-project sign at 14 px, the box a project mark has there", async () => {
		await draw({ status: "working" } as ListNode["info"]);
		const place = document.querySelector('[data-testid="row-place"]');
		expect(place?.textContent).toBe("No project");
		const lead = place?.firstElementChild;
		expect(lead?.tagName.toLowerCase()).toBe("svg");
		expect(lead?.getAttribute("class")?.split(" ")).toEqual(
			expect.arrayContaining(["lucide-square-dashed", "size-3.5", "shrink-0"]),
		);
	});
});

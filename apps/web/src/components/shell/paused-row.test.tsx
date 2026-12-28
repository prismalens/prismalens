// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/wire";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ListNode, threadList } from "@/lib/thread-list";
import { shownStatus } from "@/lib/thread-status";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Peek } from "./RowPeek";
import { ThreadList } from "./ThreadList";
import { ThreadMenu } from "./ThreadMenu";

// The card and the menu are drawn here without a router; the list test below brings its own.
vi.mock("@tanstack/react-router", async (actual) => ({
	...(await actual<typeof import("@tanstack/react-router")>()),
	useNavigate: () => vi.fn(),
}));

type Status = Parameters<typeof shownStatus>[1];
const at = "2026-11-12T10:00:00.000Z";
const NOW = Date.parse("2026-11-12T12:00:00.000Z");
type Line = { waiting: number; paused: boolean };
const held = (waiting: number): Line => ({ waiting, paused: true });

const thread = (id: string, line?: Line, over: object = {}): ThreadRow =>
	({
		id,
		title: `Thread ${id}`,
		status: "completed",
		kind: "chat",
		subject: "none",
		section: "active",
		state: { status: "done" },
		settledAt: null,
		startedAt: at,
		createdAt: at,
		updatedAt: at,
		lastActivityAt: at,
		lastVisitedAt: at,
		unseen: false,
		...(line ? { line } : {}),
		...over,
	}) as unknown as ThreadRow;

const unit = (t: ThreadRow): ThreadUnit => ({
	section: "active",
	threads: [t],
});
const node = (t: ThreadRow, status: Status): ListNode => ({
	id: t.id,
	thread: t,
	info: { status },
	at: NOW,
	unit: unit(t),
});

const may = (scopes: string[]) => ({
	via: "token",
	scopes,
	reason: null,
});
const api = (resumed: string[], scopes = ["threads:operate"]): ApiMap => ({
	"operator.whoami": may(scopes),
	"threads.resumeScheduled": (r) => {
		resumed.push(r.params.id ?? "");
		return { resumed: 0 };
	},
});

const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null | undefined) =>
	act(async () => el?.click());

describe("the state a thread with held messages shows", () => {
	it.each<Status>(["done", "stopped", "waiting"])(
		"is paused for a %s one",
		(status) => {
			expect(shownStatus({ settledAt: null, line: held(1) }, status)).toBe(
				"paused",
			);
		},
	);

	it.each<Status>([
		"question",
		"approval",
		"failed",
		"limited",
		"blocked",
		"interrupted",
		"working",
	])("stays %s", (status) => {
		expect(shownStatus({ settledAt: null, line: held(1) }, status)).toBe(
			status,
		);
	});

	it("stays settled for a settled one", () => {
		expect(shownStatus({ settledAt: at, line: held(1) }, "done")).toBe(
			"settled",
		);
	});

	it.each<[string, Line]>([
		["nothing waits", held(0)],
		["nothing is paused", { waiting: 2, paused: false }],
	])("does not change when %s", (_name, line) => {
		expect(shownStatus({ settledAt: null, line }, "done")).toBe("done");
	});

	it("is not counted as needing the person", () => {
		const model = threadList([
			unit(thread("a", held(1))),
			unit(thread("b", held(3), { state: { status: "stopped" } })),
		]);
		expect(model.needs).toEqual([]);
	});
});

describe("the thread list's stopped row", () => {
	it("names its mark by how many messages wait, and only when some are held", async () => {
		localStorage.clear();
		const root = createRootRoute({ component: ThreadList });
		const router = createRouter({
			routeTree: root.addChildren([
				createRoute({ getParentRoute: () => root, path: "/" }),
			]),
			history: createMemoryHistory({ initialEntries: ["/"] }),
		});
		await router.load();
		const { container, acknowledgeUnmocked } = await renderWithApp(
			<RouterProvider router={router} />,
			{
				api: {
					"threads.feed": {
						units: [
							unit(thread("one", held(1))),
							unit(thread("three", held(3))),
							unit(thread("free", { waiting: 2, paused: false })),
							unit(thread("plain")),
						],
						nextCursor: null,
						counts: {
							needs: 0,
							working: 0,
							active: 4,
							settled: 0,
							needsThreads: 0,
						},
					},
					"threads.asks": { asks: [] },
				},
			},
		);
		const marks = () =>
			Object.fromEntries(
				[...container.querySelectorAll('[data-testid="thread-row"]')].map(
					(r) => [
						r.getAttribute("data-id"),
						[...(r.parentElement?.querySelectorAll("[aria-label]") ?? [])]
							.map((e) => e.getAttribute("aria-label") ?? "")
							.filter((l) => /^(Stopped|Paused)/.test(l)),
					],
				),
			);
		await waitForUi(() =>
			expect(marks()).toEqual({
				one: ["Stopped. 1 message waiting"],
				three: ["Stopped. 3 messages waiting"],
				free: [],
				plain: [],
			}),
		);
		acknowledgeUnmocked();
	});
});

describe("the card a stopped row opens", () => {
	it("says what waits and lets the line go on", async () => {
		const resumed: string[] = [];
		await renderWithApp(
			<Peek node={node(thread("p", held(1)), "done")} now={NOW} titled />,
			{ api: api(resumed) },
		);
		expect(document.body.textContent).toContain("1 message waiting");
		await waitForUi(() => expect(q("row-fix")?.textContent).toBe("Continue"));
		expect(q("peek-status")?.textContent).toBe("StoppedContinue");
		await press(q("row-fix"));
		await vi.waitFor(() => expect(resumed).toEqual(["p"]));
	});

	it("offers no Continue to a device that may not operate", async () => {
		const app = await renderWithApp(
			<Peek node={node(thread("p", held(1)), "done")} now={NOW} titled />,
			{ api: api([], ["threads:read"]) },
		);
		await vi.waitFor(() => expect(app.calls).toContain("operator.whoami"));
		await act(async () => {});
		expect(q("peek-status")?.textContent).toBe("Stopped");
		expect(q("row-fix")).toBeNull();
	});

	it("keeps Retry for a failed thread and adds the waiting line", async () => {
		await renderWithApp(
			<Peek
				node={node(
					thread("f", held(2), {
						status: "failed",
						harness: "codex",
						state: { status: "failed" },
						section: "needs",
						unseen: true,
						lastVisitedAt: "2026-11-12T09:00:00.000Z",
					}),
					"failed",
				)}
				now={NOW}
				titled
			/>,
			{ api: api([]) },
		);
		await waitForUi(() => expect(q("row-fix")?.textContent).toBe("Retry"));
		expect(q("peek-held")?.textContent).toBe("2 messages waiting");
	});
});

describe("Continue in a stopped thread's menu", () => {
	const items = () =>
		[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
			(i) => i.textContent === "Continue",
		);
	const menu = async (t: ThreadRow, scopes: string[], resumed: string[]) => {
		const app = await renderWithApp(
			<ThreadMenu thread={t} where="row" defaultOpen onSettle={() => {}} />,
			{ api: api(resumed, scopes) },
		);
		await waitForUi(() =>
			expect(
				document.querySelectorAll('[role="menuitem"]').length,
			).toBeGreaterThan(3),
		);
		await act(async () => {});
		return app;
	};

	it("lets the line go on", async () => {
		const resumed: string[] = [];
		const app = await menu(thread("m", held(1)), ["threads:operate"], resumed);
		await waitForUi(() => expect(items()).toHaveLength(1));
		await press(items()[0]);
		await vi.waitFor(() => expect(resumed).toEqual(["m"]));
		app.acknowledgeUnmocked();
	});

	it.each<[string, ThreadRow, string[]]>([
		["nothing waits", thread("m", held(0)), ["threads:operate"]],
		["nothing is paused", thread("m"), ["threads:operate"]],
		["the device may not operate", thread("m", held(1)), []],
	])("is absent when %s", async (_name, t, scopes) => {
		const app = await menu(t, scopes, []);
		await act(() => new Promise((done) => setTimeout(done, 100)));
		expect(items()).toEqual([]);
		app.acknowledgeUnmocked();
	});
});

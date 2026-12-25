// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk, ThreadRow, ThreadUnit } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode, useState } from "react";
import { expect, it, vi } from "vitest";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { threadList } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { ThreadListView, type ThreadListViewProps } from "./ThreadListView";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
	useAnsweredHere: () => [],
}));
// The card's code fails to load, as on a dropped link.
vi.mock("./RowAskPop", async () => {
	throw new Error("chunk failed");
});
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const row = (
	id: string,
	status: string,
	min: number,
	over: Partial<ThreadRow> = {},
) =>
	({
		id,
		title: `Thread ${id}`,
		status: status === "failed" ? "failed" : "completed",
		kind: "chat",
		createdAt: ago(200),
		lastActivityAt: ago(min),
		lastVisitedAt: ago(min),
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		section: status === "done" ? "active" : "needs",
		state: { status },
		...over,
	}) as unknown as ThreadRow;
const listOf = (...rows: ThreadRow[]) =>
	threadList(
		rows.map((t): ThreadUnit => ({ section: t.section, threads: [t] })),
	);
const permission = (id: string): RowAskEntry => ({
	ask: {
		askId: `ask-${id}`,
		threadId: id,
		kind: "permission",
		requiresHost: false,
		source: { kind: "agent" },
		title: `Run ${id}`,
		openedAt: ago(1),
	} as unknown as PendingAsk,
	ended: false,
	accessLevel: null,
});
const asksFor = (...ids: string[]) =>
	new Map(ids.map((id) => [id, [permission(id)]]));

type Props = Partial<ThreadListViewProps> & Pick<ThreadListViewProps, "model">;
async function draw(first: Props) {
	let show: (p: Props) => void = () => {};
	function List() {
		const [props, setProps] = useState(first);
		show = setProps;
		return (
			<ThreadListView asks={new Map()} now={NOW} currentId={null} {...props} />
		);
	}
	const root = createRootRoute({ component: List });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await renderWithApp(<RouterProvider router={router} />);
	return { router, again: (next: Props) => act(async () => show(next)) };
}

const q = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.querySelector<T>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null) => act(async () => el?.click());
/** Waits for `check` while code loads and draws by itself, as it does outside a test's `act`. */
async function until(check: () => void) {
	const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
	env.IS_REACT_ACT_ENVIRONMENT = false;
	try {
		await vi.waitFor(check, { timeout: 3000 });
	} finally {
		env.IS_REACT_ACT_ENVIRONMENT = true;
	}
	await act(async () => new Promise((r) => setTimeout(r, 20)));
}

it("keeps an ask answerable when its card's code does not load", async () => {
	vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
		new DOMRect(0, 0, 10, 10),
	] as unknown as DOMRectList);
	const { router } = await draw({
		model: listOf(row("a", "approval", 2)),
		asks: asksFor("a"),
	});
	await act(async () => {
		document
			.querySelector('a[data-id="a"]')
			?.dispatchEvent(
				new KeyboardEvent("keydown", { key: " ", bubbles: true }),
			);
	});
	await until(() => expect(q("row-ask-failed")).not.toBeNull());
	expect(q("row-ask-failed")?.textContent).toBe(
		"The ask did not load.RetryOpen to answer",
	);
	const open = [...(q("row-ask-failed")?.querySelectorAll("button") ?? [])].at(
		-1,
	) as HTMLButtonElement;
	await press(open);
	expect(router.state.location.pathname).toBe("/threads/a");
});

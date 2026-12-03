// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { threadList } from "@/lib/thread-list";
import { ThreadTreeView } from "./ThreadTree";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: ReactNode }) =>
		createElement("a", props, children),
}));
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
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const unit = (
	id: string,
	section: "active" | "settled",
	at: string,
	over: Partial<ThreadRow> = {},
): ThreadUnit => ({
	section,
	incident: null,
	threads: [
		{
			id,
			title: `Thread ${id}`,
			status: "completed",
			kind: "chat",
			origin: "local",
			schemaVersion: 1,
			createdAt: "2026-11-12T06:00:00.000Z",
			updatedAt: at,
			lastActivityAt: at,
			lastVisitedAt: at,
			settledAt: section === "settled" ? at : null,
			unseen: false,
			latestText: null,
			projectName: "shop",
			titleSetBy: null,
			serviceName: null,
			section,
			state: { status: "done" },
			...over,
		} as unknown as ThreadRow,
	],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	localStorage.clear();
	localStorage.setItem("pl.threads.settledOpen", "1");
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const draw = () =>
	act(async () =>
		root.render(
			createElement(ThreadTreeView, {
				model: threadList(
					[
						unit("live", "active", "2026-11-12T11:00:00.000Z"),
						unit("old", "settled", "2026-11-12T08:00:00.000Z", {
							branch: "feat/x",
						}),
					],
					0,
					1,
				),
				asks: new Map(),
				now: NOW,
				currentId: null,
			}),
		),
	);
const rowIn = (section: string) =>
	container.querySelector(
		`[data-testid="${section}"] [data-testid="thread-row"]`,
	) as HTMLElement;
const childIds = (el: Element) =>
	Array.from(el.children, (c) => c.getAttribute("data-testid"));

describe("a settled row in the sidebar is one line", () => {
	it("draws status, title and age in one line, with no context or meta line under it", async () => {
		await draw();
		const settled = rowIn("thread-section-settled");
		expect(settled.getAttribute("data-id")).toBe("old");
		expect(childIds(settled)).toEqual(["row-one-line"]);
		const line = settled.querySelector(
			'[data-testid="row-one-line"]',
		) as HTMLElement;
		expect(line.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
			"Done",
		);
		expect(line.querySelector('[data-testid="row-title"]')?.textContent).toBe(
			"Thread old",
		);
		expect(line.querySelector('[data-testid="row-age"]')?.textContent).toBe(
			"4h",
		);
		expect(settled.querySelector('[data-testid="row-context"]')).toBeNull();
		expect(settled.querySelector('[data-testid="row-meta"]')).toBeNull();
		expect(settled.querySelector('[data-testid="row-branch"]')).toBeNull();
	});

	it("leaves an active row's lines as they were: context, title and meta", async () => {
		await draw();
		const active = rowIn("thread-section-threads");
		expect(active.getAttribute("data-id")).toBe("live");
		expect(childIds(active)).toEqual(["row-context", "row-title", "row-meta"]);
		expect(active.querySelector('[data-testid="row-one-line"]')).toBeNull();
	});
});

describe("a one-line row's hover actions", () => {
	const actionsOf = (row: HTMLElement) =>
		row
			.closest('[data-testid="thread-row-wrap"]')
			?.querySelector<HTMLElement>("[data-row-actions]");

	it("are centred on the 32 px row, not held at the second line's height, so they never reach the next row", async () => {
		await draw();
		const actions = actionsOf(rowIn("thread-section-settled"));
		expect(actions?.className).toContain("top-1/2");
		expect(actions?.className).toContain("-translate-y-1/2");
		expect(actions?.className).not.toContain("top-[1.375rem]");
	});

	it("take the place of the status and age, which hide on hover and on keyboard focus", async () => {
		await draw();
		const line = rowIn("thread-section-settled").querySelector(
			'[data-testid="row-one-line"]',
		);
		const corner = line?.querySelector(
			'[data-testid="row-age"]',
		)?.parentElement;
		expect(corner?.className).toContain("group-hover/row:invisible");
		expect(corner?.className).toContain(
			"group-has-[:focus-visible]/row:invisible",
		);
	});

	it("leave a multi-line row as it was: actions at the second line, status and age always shown", async () => {
		await draw();
		const active = rowIn("thread-section-threads");
		const actions = actionsOf(active);
		expect(actions?.className).toContain("top-[1.375rem]");
		expect(actions?.className).not.toContain("top-1/2");
		const corner = active.querySelector('[data-testid="row-corner"]');
		expect(corner?.className ?? "").not.toContain("invisible");
		expect(
			active.querySelector('[data-testid="row-age"]')?.parentElement?.className,
		).not.toContain("invisible");
	});
});

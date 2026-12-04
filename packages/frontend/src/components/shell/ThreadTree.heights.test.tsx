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

const thread = (over: Partial<ThreadRow> & { state?: unknown }): ThreadRow =>
	({
		id: "t",
		title: "Thread",
		status: "completed",
		kind: "chat",
		origin: "local",
		schemaVersion: 1,
		createdAt: "2026-11-12T10:00:00.000Z",
		updatedAt: "2026-11-12T10:00:00.000Z",
		lastActivityAt: "2026-11-12T11:00:00.000Z",
		lastVisitedAt: "2026-11-12T11:30:00.000Z",
		settledAt: null,
		pinnedAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		section: "active",
		...over,
	}) as ThreadRow;

const unit = (
	t: ThreadRow,
	section: ThreadUnit["section"] = "active",
): ThreadUnit => ({
	section,
	incident: null,
	threads: [t],
});

const UNITS: ThreadUnit[] = [
	unit(
		thread({
			id: "need-1",
			title: "Needs one",
			state: { status: "approval" },
		}),
	),
	unit(
		thread({
			id: "need-2",
			title: "Needs two",
			state: { status: "question" },
		}),
	),
	unit(
		thread({
			id: "pin-1",
			title: "Pinned one",
			pinnedAt: "2026-11-12T10:30:00.000Z",
			state: { status: "working" },
		}),
	),
	unit(
		thread({
			id: "act-1",
			title: "Active one",
			state: { status: "working" },
		}),
	),
	unit(
		thread({
			id: "set-1",
			title: "Settled one",
			section: "settled",
			settledAt: "2026-11-12T10:00:00.000Z",
		}),
		"settled",
	),
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const renderTree = () =>
	act(async () =>
		root.render(
			createElement(ThreadTreeView, {
				model: threadList(UNITS),
				asks: new Map(),
				now: NOW,
				currentId: null,
			}),
		),
	);

describe("ThreadTree section heights", () => {
	it("raises Needs you rows, keeps Pinned and Threads flat with gap-1, and puts open Settled rows inside a well", async () => {
		await renderTree();

		const sectionClasses = [
			"thread-section-needs",
			"thread-section-pinned",
			"thread-section-threads",
		].map((id) => ({
			id,
			hasGap1:
				container
					.querySelector(`[data-testid="${id}"]`)
					?.classList.contains("gap-1") ?? false,
		}));
		expect(sectionClasses).toEqual([
			{ id: "thread-section-needs", hasGap1: true },
			{ id: "thread-section-pinned", hasGap1: true },
			{ id: "thread-section-threads", hasGap1: true },
		]);

		const activeRow = (id: string) =>
			container.querySelector(`[data-testid="thread-row"][data-id="${id}"]`);
		const activeRows = [
			activeRow("need-1"),
			activeRow("need-2"),
			activeRow("pin-1"),
			activeRow("act-1"),
		];
		expect(activeRows.map((row) => row?.getAttribute("data-id"))).toEqual([
			"need-1",
			"need-2",
			"pin-1",
			"act-1",
		]);
		expect(activeRows.map((row) => row?.classList.contains("raised"))).toEqual([
			true,
			true,
			false,
			false,
		]);

		const settledSection = container.querySelector(
			'[data-testid="thread-section-settled"]',
		);
		expect(settledSection?.querySelector(".well")).toBeNull();

		const toggle = settledSection?.querySelector(
			'[data-testid="settled-toggle"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			toggle?.click();
		});

		const well = settledSection?.querySelector(".well");
		const settledRow = well?.querySelector(
			'[data-testid="thread-row"][data-id="set-1"]',
		);
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		expect(settledRow?.getAttribute("data-id")).toBe("set-1");
		expect(settledRow?.classList.contains("raised")).toBe(false);
	});
});

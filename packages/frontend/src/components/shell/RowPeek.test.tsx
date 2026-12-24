// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListNode } from "@/lib/thread-list";
import { Peek } from "./RowPeek";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/shell/RowFix", () => ({
	RowFix: ({ id }: { id: string }) => createElement("i", null, id),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const thread = (over: Partial<ThreadRow>): ThreadRow =>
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
		unseen: false,
		latestText: "Opened the fix",
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		section: "active",
		...over,
	}) as ThreadRow;

const node = (t: ThreadRow): ListNode => ({
	id: t.id,
	thread: t,
	info: { status: "done" },
	at: Date.parse(t.lastActivityAt),
	unit: {
		section: "active",
		threads: [t],
	} as ThreadUnit,
});

const pr = {
	number: 412,
	tone: "open" as const,
	count: 3,
	stack: [
		{ number: 412, tone: "open" as const, title: "fix: retry the payment" },
		{ number: 410, tone: "merged" as const, title: "test: cover rounding" },
	],
};

let host: HTMLDivElement;
let root: Root;
const draw = (n: ListNode, titled = false) =>
	renderIt(createElement(Peek, { node: n, now: NOW, titled }));
const renderIt = (el: ReturnType<typeof createElement>) =>
	act(async () => root.render(el));
const text = (id: string) =>
	host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("Peek, the card a row opens", () => {
	it("says the status, the last words, each open PR, and the model with how many PRs merged", async () => {
		await draw(node(thread({ harness: "claude-code", model: "opus", pr })));
		expect(text("peek-status")).toBe("Done");
		expect(text("peek-latest")).toBe("Opened the fix");
		expect(
			[...host.querySelectorAll('[data-testid="peek-pr"]')].map(
				(p) => p.textContent,
			),
		).toEqual(["#412fix: retry the payment"]);
		expect(text("peek-agent")).toBe("opus · 1 merged · 1 more PR");
	});

	it("lists every open PR and the branch, and tells closed ones from merged", async () => {
		const stack = [
			{ number: 9, tone: "failing" as const, title: "fix: nine" },
			{ number: 7, tone: "draft" as const, title: "fix: seven" },
			{ number: 8, tone: "closed" as const, title: "fix: eight" },
			{ number: 6, tone: "merged" as const, title: "fix: six" },
		];
		await draw(
			node(
				thread({
					model: "opus",
					branch: "fix/retry",
					pr: { number: 9, tone: "failing", count: 4, stack },
				}),
			),
		);
		expect(
			[...host.querySelectorAll('[data-testid="peek-pr"]')].map(
				(p) => p.textContent,
			),
		).toEqual(["#9Failing", "#7Draft"]);
		expect(text("peek-agent")).toBe("opus · fix/retry · 1 merged · 1 closed");
	});

	it("says why a failed thread stopped, and says it once", async () => {
		const failed = thread({
			status: "failed",
			error: "Exited with code 137",
			latestText: "Exited with code 137",
			unseen: true,
		});
		await draw({ ...node(failed), info: { status: "failed" } });
		expect(text("peek-status")).toContain("Failed");
		expect(text("peek-why")).toBe("Exited with code 137");
		expect(text("peek-latest")).toBeNull();
	});

	it("leaves out last words that only name the PR its own line shows", async () => {
		await draw(node(thread({ latestText: "Opened PR #412.", pr })));
		expect(text("peek-latest")).toBeNull();
	});

	it("says the title only when the row cuts it", async () => {
		const n = node(thread({ title: "Retry the payment" }));
		await draw(n);
		expect(host.textContent).not.toContain("Retry the payment");
		await draw(n, true);
		expect(host.textContent).toContain("Retry the payment");
	});
});

describe("the card's fix", () => {
	const failing = { number: 7, tone: "failing" as const, count: 1 };
	const fixOf = async (t: ThreadRow, info: ListNode["info"]) => {
		await draw({ ...node(t), info });
		return (
			host.querySelector('[data-testid="peek-status"] i')?.textContent ?? null
		);
	};

	it("asks for the PR's checks when the PR fails and the status has no fix of its own", async () => {
		expect(await fixOf(thread({ pr: failing }), { status: "blocked" })).toBe(
			"needs.fixChecks",
		);
	});

	it("offers nothing when the status has no fix and the PR is fine", async () => {
		expect(await fixOf(thread({ pr }), { status: "blocked" })).toBeNull();
	});

	it("keeps the status's own fix before the PR's, and leaves an ask to its own card", async () => {
		expect(
			await fixOf(thread({ pr: failing, unseen: true }), {
				status: "failed",
			}),
		).toBe("needs.retry");
		expect(
			await fixOf(thread({ pr: failing }), { status: "approval" }),
		).toBeNull();
	});
});

describe("a thread with no title", () => {
	it.each(["chat", "run"])("reads New thread (%s)", async (kind) => {
		const t = thread({ title: null } as Partial<ThreadRow>);
		await draw(node({ ...t, kind } as ThreadRow), true);
		expect(host.querySelector("p")?.textContent).toBe("New thread");
	});
});

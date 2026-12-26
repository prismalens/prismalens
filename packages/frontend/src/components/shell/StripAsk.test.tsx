// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk, ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { type ThreadListModel, threadList } from "@/lib/thread-list";
import { StripAsk } from "./StripAsk";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = "/";
let listed: ThreadListModel;
let asks: Map<string, RowAskEntry[]>;
vi.mock("@tanstack/react-router", () => ({
	useLocation: () => pathname,
	Link: ({
		to,
		params,
		children,
		...props
	}: {
		to: string;
		params: { id: string };
		children?: ReactNode;
	}) =>
		createElement(
			"a",
			{ ...props, href: to.replace("$id", params.id) },
			children,
		),
}));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadListModel: () => ({ model: listed, asks }),
}));

const unit = (id: string, status: string): ThreadUnit => ({
	section: "needs",
	threads: [
		{
			id,
			title: `Thread ${id}`,
			status: "completed",
			kind: "chat",
			createdAt: "2026-11-12T10:00:00.000Z",
			lastActivityAt: "2026-11-12T10:00:00.000Z",
			lastVisitedAt: "2026-11-12T10:00:00.000Z",
			settledAt: null,
			unseen: false,
			section: "needs",
			state: { status },
		} as unknown as ThreadRow,
	],
});
const asked = (
	id: string,
	command: string,
	openedAt: string,
): [string, RowAskEntry[]] => [
	id,
	[
		{
			ask: {
				askId: `ask-${id}`,
				threadId: id,
				kind: "permission",
				requiresHost: false,
				source: { kind: "agent" },
				title: command,
				openedAt,
				permission: { toolKind: "execute", command, options: [] },
			} as PendingAsk,
			ended: false,
			accessLevel: null,
		},
	],
];

const strip = async (at: string) => {
	pathname = at;
	const host = document.createElement("div");
	const root = createRoot(host);
	onTestFinished(() => act(() => root.unmount()));
	await act(async () =>
		root.render(
			<StripAsk>
				<b>Connected</b>
			</StripAsk>,
		),
	);
	const link = host.querySelector("a");
	return {
		text: [...(link?.children ?? host.children)].map((c) => c.textContent),
		href: link?.getAttribute("href") ?? null,
	};
};

const wait = () => {
	listed = threadList([
		unit("old", "approval"),
		unit("new", "approval"),
		unit("bad", "failed"),
	]);
	asks = new Map([
		asked("old", "pnpm test", "2026-11-12T11:00:00.000Z"),
		asked("new", "git push", "2026-11-12T11:05:00.000Z"),
	]);
};

it("names the thread that asked last and what it asks, and opens it", async () => {
	wait();
	expect(await strip("/threads/other")).toEqual({
		text: ["Thread new", "git push"],
		href: "/threads/new",
	});
});

it("leaves out the thread on screen, whose card already asks", async () => {
	wait();
	expect(await strip("/threads/new")).toEqual({
		text: ["Thread old", "pnpm test"],
		href: "/threads/old",
	});
});

it("keeps the bar's own words while nothing waits for an answer, a failure included", async () => {
	listed = threadList([unit("bad", "failed")]);
	asks = new Map();
	expect(await strip("/threads/other")).toEqual({
		text: ["Connected"],
		href: null,
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StoppedBy } from "@prismalens/wire";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { formatClock } from "@/lib/format-time";
import { renderWithApp } from "@/test/render";
import { previews } from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadsStoppedCard } from "./ThreadCards";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({
		children,
		to,
		params,
		search,
		"data-testid": testId,
	}: {
		children: ReactNode;
		to: string;
		params?: { id?: string };
		search?: Record<string, string>;
		"data-testid"?: string;
	}) => {
		const path = params?.id ? to.replace("$id", params.id) : to;
		return (
			<a
				href={search ? `${path}?${new URLSearchParams(search)}` : path}
				data-testid={testId}
			>
				{children}
			</a>
		);
	},
}));

const TS = "2026-11-12T04:00:00Z";

async function show(stoppedBy?: StoppedBy, on = false) {
	const app = await renderWithApp(
		<ThreadsStoppedCard
			event={
				{
					kind: "threads_stopped",
					ts: TS,
					stops: [
						{
							threadId: "t-1",
							title: "Check the pool",
							link: "/threads/t-1",
							reason: "user_stop",
							...(stoppedBy ? { stoppedBy } : {}),
						},
					],
				} as never
			}
		/>,
		{ api: { "previews.list": previews(on) } },
	);
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	return app.container.querySelector('[data-testid="threads-stopped"]');
}

describe("ThreadsStoppedCard", () => {
	it("says an app stopped the thread, by its name as text", async () => {
		const card = await show({ by: "app", id: "app-1", name: "Claude Code" });
		expect(card?.textContent).toBe(
			`Check the pool stopped: stopped by Claude Code${formatClock(TS)}`,
		);
		expect(card?.querySelectorAll("a")).toHaveLength(1);
	});

	it("links the app to its page while the preview is on", async () => {
		const card = await show(
			{ by: "app", id: "app-1", name: "Claude Code" },
			true,
		);
		const link = card?.querySelector('[data-testid="transcript-app"]');
		expect(link?.textContent).toBe("Claude Code");
		expect(link?.getAttribute("href")).toBe("/settings?tab=apps&app=app-1");
	});

	it.each<[string, boolean, number]>([
		["links the thread that stopped it", false, 2],
		["has no link to a stopping thread since deleted", true, 1],
	])("%s", async (_, gone, anchors) => {
		const card = await show({
			by: "thread",
			id: "t-2",
			title: "Fix the flaky test",
			...(gone ? { gone } : {}),
		});
		expect(card?.textContent).toBe(
			`Check the pool stopped: stopped by another thread, Fix the flaky test${formatClock(TS)}`,
		);
		expect(card?.querySelectorAll("a")).toHaveLength(anchors);
	});

	it("says the user stopped it when no one else is named", async () => {
		const card = await show();
		expect(card?.textContent).toBe(
			`Check the pool stopped: stopped by the user${formatClock(TS)}`,
		);
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { resetFeedback } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Route } from "./$id";

const address = vi.hoisted(() => ({ id: "a" }));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	createFileRoute: () => (options: { component: React.ComponentType }) => ({
		options,
		useParams: () => ({ id: address.id }),
	}),
	useNavigate: () => vi.fn(),
	Link: () => null,
}));
/** The page draws each control for a phone and for a wide window: the first will do. */
const press = (query: string, words?: string) =>
	act(async () => {
		const at = Array.from(document.querySelectorAll<HTMLElement>(query)).find(
			(el) => !words || el.textContent?.trim() === words,
		);
		if (!at) throw new Error(`nothing to press: ${query}`);
		at.click();
	});

const schedule = (id: string) => ({
	id,
	name: `Check ${id}`,
	brief: "Look",
	repositoryId: null,
	repositoryName: null,
	recurrence: {
		type: "interval",
		everyMinutes: 60,
		anchorAt: "2026-11-10T00:00:00.000Z",
	},
	description: "Every hour",
	harness: "claude-code",
	model: null,
	effort: null,
	accessLevel: "auto",
	enabled: true,
	pausedReason: null,
	nextRunAt: "2099-11-10T00:00:00.000Z",
	lastTick: null,
	liveRunId: null,
	waitsFor: null,
	missedPolicy: "skip",
});

it.each([
	{
		route: "schedules.runNow",
		use: () => press("button", "Run now"),
		says: "Run not started: Check a: It was refused.",
	},
	{
		route: "schedules.setEnabled",
		use: () => press("[role=switch]"),
		says: "Schedule not updated: Check a: It was refused.",
	},
])(
	"a refused $route names the schedule it was pressed on after another one opens",
	async ({ route, use, says }) => {
		address.id = "a";
		const screen = feedbackScreen();
		let refuse = () => {};
		const Page = Route.options.component as React.ComponentType;
		const app = await renderWithApp(<Page />, {
			api: {
				"schedules.list": {
					schedules: ["a", "b"].map(schedule),
					inThreads: [],
					canEdit: true,
				},
				"schedules.messages": { messages: [], nextCursor: null },
				"threads.asks": { asks: [] },
				"settings.harnesses.getHarnesses": { harnesses: [] },
				"settings.harnesses.getSettings": {},
				"repositories.list": { data: [], total: 0 },
				"schedules.preview": { next: [] },
				[route]: () =>
					new Promise((_, reject) => {
						refuse = () => reject(new Error("It was refused."));
					}),
			},
		});
		const title = () => app.container.querySelector("h1")?.textContent;
		await waitForUi(() => expect(title()).toBe("Check a"));
		await use();
		address.id = "b";
		await app.rerender(<Page />);
		await waitForUi(() => expect(title()).toBe("Check b"));
		await act(async () => refuse());
		await waitForUi(() => expect(screen.standing()).toBe(says));
		await app.unmount();
		resetFeedback();
	},
);

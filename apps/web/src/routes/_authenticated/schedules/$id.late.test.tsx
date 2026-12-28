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
const pressed = (selector: string) =>
	document.querySelector<HTMLElement>(selector)?.click();

const schedule = (id: string) => ({
	id,
	name: `Check ${id}`,
	brief: "Check the pager",
	enabled: true,
	description: "Every hour",
	recurrence: {
		type: "interval",
		everyMinutes: 60,
		anchorAt: "2026-01-01T00:00:00.000Z",
	},
	missedPolicy: "skip",
	repositoryId: null,
	repositoryName: null,
	harness: "claude-code",
	model: null,
	effort: null,
	accessLevel: null,
	lastTick: null,
	waitsFor: null,
	liveRunId: null,
	nextRunAt: null,
	pausedReason: null,
});

it.each([
	{
		route: "schedules.runNow",
		press: () =>
			[...document.querySelectorAll("button")]
				.find((b) => b.textContent === "Run now")
				?.click(),
		says: "Run not started: Check a: It was refused.",
	},
	{
		route: "schedules.setEnabled",
		press: () => pressed('[aria-label="Check a on"]'),
		says: "Schedule not updated: Check a: It was refused.",
	},
])(
	"a refused $route names the schedule it was pressed on after another one opens",
	async ({ route, press, says }) => {
		address.id = "a";
		const screen = feedbackScreen();
		let refuse = () => {};
		const Page = Route.options.component as React.ComponentType;
		const app = await renderWithApp(<Page />, {
			api: {
				"schedules.list": {
					schedules: [schedule("a"), schedule("b")],
					inThreads: [],
					canEdit: true,
					hostName: "host",
				},
				"schedules.messages": { messages: [], nextCursor: null },
				"settings.harnesses.getHarnesses": { harnesses: [] },
				"settings.harnesses.getSettings": {},
				"repositories.list": { data: [], total: 0 },
				[route]: () =>
					new Promise((_, reject) => {
						refuse = () => reject(new Error("It was refused."));
					}),
			},
		});
		const title = () => app.container.querySelector("h1")?.textContent;
		await waitForUi(() => expect(title()).toBe("Check a"));
		await act(async () => press());
		address.id = "b";
		await app.rerender(<Page />);
		await waitForUi(() => expect(title()).toBe("Check b"));
		await act(async () => refuse());
		await waitForUi(() => expect(screen.standing()).toBe(says));
		await app.unmount();
		resetFeedback();
	},
);

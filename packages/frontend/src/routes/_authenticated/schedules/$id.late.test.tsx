// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { resetFeedback } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Route } from "./$id";

const address = vi.hoisted(() => ({ id: "a" }));
const header = vi.hoisted(() => ({
	ctx: null as null | {
		runNow: () => void;
		setEnabled: (on: boolean) => void;
	},
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	createFileRoute: () => (options: { component: React.ComponentType }) => ({
		options,
		useParams: () => ({ id: address.id }),
	}),
	useNavigate: () => vi.fn(),
	Link: () => null,
}));
vi.mock("@/components/schedules/ScheduleParts", async (original) => ({
	...(await original<typeof import("@/components/schedules/ScheduleParts")>()),
	ScheduleHeader: ({ name, ctx }: { name: string; ctx: never }) => {
		header.ctx = ctx;
		return <h1>{name}</h1>;
	},
}));

it.each([
	{
		route: "schedules.runNow",
		press: () => header.ctx?.runNow(),
		says: "Run not started: Check a: It was refused.",
	},
	{
		route: "schedules.setEnabled",
		press: () => header.ctx?.setEnabled(false),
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
				"schedules.get": ({ params }: ApiRequest) => ({
					schedule: {
						id: params.id,
						name: `Check ${params.id}`,
						enabled: true,
						subject: "none",
						description: "Daily",
						recurrence: { type: "interval", everyMs: 3_600_000 },
						missedPolicy: "skip",
						liveRunId: null,
						nextRunAt: null,
						pausedReason: null,
					},
					canEdit: true,
					hostName: "host",
					ticks: [],
					nextCursor: null,
				}),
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

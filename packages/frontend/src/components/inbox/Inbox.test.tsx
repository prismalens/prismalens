// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiMap, renderWithApp } from "@/test/render";
import { Inbox } from "./Inbox";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => () => {},
	Link: ({
		children,
		"data-testid": testId,
	}: {
		children?: ReactNode;
		"data-testid"?: string;
	}) => (
		<a href="/stub" data-testid={testId}>
			{children}
		</a>
	),
}));

type Read = "lastDelivery" | "alertmanager" | "prometheus";
const READS: Read[] = ["lastDelivery", "alertmanager", "prometheus"];
const NOW = Date.UTC(2026, 0, 15, 12);

const noRows = {
	data: [],
	pagination: { total: 0, limit: 100, offset: 0, hasMore: false },
};

/** An empty workspace with the agent ready; only the intake reads vary. */
const api = (intake: (read: Read) => unknown): ApiMap => ({
	"incidents.list": noRows,
	"alerts.list": noRows,
	"alerts.getStats": { byStatus: {} },
	"services.list": noRows,
	"setup.getStatus": { steps: { codeLocation: true } },
	"settings.harnesses.getHarnesses": {
		selection: { harness: "claude" },
		harnesses: [
			{
				id: "claude",
				label: "Claude Code",
				installed: true,
				checked: { outcome: "answers-acp" },
			},
		],
	},
	"webhooks.lastDelivery": () => intake("lastDelivery"),
	"integrations.listConnections": ({ query }) =>
		intake(query.templateId as Read),
});

const empty = (read: Read) => (read === "lastDelivery" ? null : []);

/** Renders, then waits until only `inFlight` reads are still unanswered. */
async function render(intake: (read: Read) => unknown, inFlight: number) {
	const app = await renderWithApp(<Inbox filter="" now={NOW} />, {
		api: api(intake),
		// The app's staleTime, so only a read with no data is asked again on a new mount.
		queryClient: new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
		}),
	});
	await act(() =>
		vi.waitFor(() => expect(app.queryClient.isFetching()).toBe(inFlight)),
	);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	const find = (testId: string) =>
		app.container.querySelector(`[data-testid="${testId}"]`);
	return { ...app, find };
}

/** Each tile's label, value and sub line, in order. */
const tiles = (root: Element | null) =>
	Array.from(root?.children ?? [], (tile) =>
		Array.from(
			tile.firstElementChild?.children ?? [],
			(line) => line.textContent,
		),
	);

describe("Inbox intake reads", () => {
	it.each(READS)(
		"renders its tiles and empty text, not loading, when the %s read failed and the others succeeded",
		async (broken) => {
			let asked = 0;
			const { find } = await render((read) => {
				if (read !== broken) return empty(read);
				// Parks a refetch loop, so it fails here and does not run on into the next test.
				if (++asked > 5) return new Promise(() => {});
				throw new Error("read failed");
			}, 0);
			expect(find("inbox")?.getAttribute("aria-busy")).toBe(null);
			expect(tiles(find("inbox-tiles"))).toEqual([
				["Getting worse", "All quiet", "Nothing is firing"],
				["Alerts", "Nothing firing", "No alert has cleared yet"],
				["Services", "None yet", "Add the services your alerts come from"],
			]);
			expect(find("needs-empty")?.textContent).toBe("Nothing needs you.");
		},
	);

	it.each(READS)("shows loading while the %s read is pending", async (slow) => {
		const { find } = await render(
			(read) => (read === slow ? new Promise(() => {}) : empty(read)),
			1,
		);
		expect(find("inbox")?.getAttribute("aria-busy")).toBe("true");
		expect(find("needs-empty")).toBe(null);
	});
});

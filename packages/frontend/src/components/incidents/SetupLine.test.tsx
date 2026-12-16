// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	type ApiMap,
	type RenderedApp,
	renderHookWithApp,
	renderWithApp,
} from "@/test/render";
import { SetupLine, useSetupProgress } from "./SetupLine";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({
		children,
		to,
		search,
	}: {
		children?: ReactNode;
		to: string;
		search?: { tab: string };
	}) => <a href={search ? `${to}?tab=${search.tab}` : to}>{children}</a>,
}));

type Read = "setup" | "harnesses";
const READS: Read[] = ["setup", "harnesses"];

const api = (respond: (read: Read) => unknown): ApiMap => ({
	"setup.getStatus": () => respond("setup"),
	"settings.harnesses.getHarnesses": () => respond("harnesses"),
});

const empty = (read: Read) =>
	read === "setup"
		? { steps: { codeLocation: false } }
		: {
				selection: { harness: "claude" },
				harnesses: [
					{
						id: "claude",
						label: "Claude Code",
						installed: true,
						checked: { outcome: "answers-acp" },
					},
				],
			};

/** Renders, then waits until only `inFlight` reads are still unanswered. */
async function render(respond: (read: Read) => unknown, inFlight = 0) {
	const app = await renderWithApp(<SetupLine />, { api: api(respond) });
	await settle(app, inFlight);
	return app;
}

async function settle(app: RenderedApp, inFlight: number) {
	await act(() =>
		vi.waitFor(() => {
			expect(app.calls).toHaveLength(2);
			expect(app.queryClient.isFetching()).toBe(inFlight);
		}),
	);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("SetupLine setup reads", () => {
	it.each(READS)(
		"renders an empty loading wrapper while the %s read is pending",
		async (slow) => {
			const { container } = await render(
				(read) => (read === slow ? new Promise(() => {}) : empty(read)),
				1,
			);
			expect(
				container
					.querySelector('[data-behaviour="read"]')
					?.getAttribute("data-state"),
			).toBe("loading");
			expect(container.textContent).toBe("");
		},
	);

	it.each(READS)(
		"renders a problem without an empty claim when the %s read failed with no data",
		async (broken) => {
			const { container } = await render((read) => {
				if (read === broken) throw new Error("read failed");
				return empty(read);
			});
			expect(
				container
					.querySelector('[data-behaviour="read"]')
					?.getAttribute("data-state"),
			).toBe("failed");
			expect(container.querySelector('[role="alert"]')?.textContent).toContain(
				"Setup progress did not load.",
			);
			expect(container.textContent).not.toContain("no code linked");
		},
	);

	it("says one step is left, no code linked, with a link to services when the agent is ready", async () => {
		const { container } = await render(empty);
		const line = container.querySelector('[data-testid="setup-line"]');
		expect(line?.querySelector("span")?.textContent).toBe(
			"One setup step left: no code linked.",
		);
		const link = line?.querySelector("a");
		expect(link?.textContent).toBe("Link code");
		expect(link?.getAttribute("href")).toBe("/services");
	});
});

describe("useSetupProgress gates", () => {
	// The Operations inbox's aria-busy gate reads `loaded`, so a failure must answer it.
	it.each(READS)(
		"reports loaded true and a failed read when the %s read failed and the others succeeded",
		async (broken) => {
			const app = await renderHookWithApp(useSetupProgress, {
				api: api((read) => {
					if (read === broken) throw new Error("read failed");
					return empty(read);
				}),
			});
			await settle(app, 0);
			expect(app.result.current.loaded).toBe(true);
			expect(app.result.current.read.status).toBe("failed");
		},
	);
});

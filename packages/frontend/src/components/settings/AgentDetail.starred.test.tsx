// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ModelsSection } from "./AgentDetail";

const STARRED = "opencode/big-pickle-free";

// OpenCode before it has reported its own list: only the shipped catalogue.
const agent = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	modelVia: "acp",
	envModel: null,
	checked: null,
	models: {
		source: "catalogue",
		asOf: "",
		entries: [
			{ id: "opencode/first-listed", name: "First Listed" },
			{ id: STARRED, name: "Big Pickle" },
		],
	},
} as unknown as HarnessStatus;

describe("Models with a starred model the agent has not listed", () => {
	it("shows it alone with Unstar, and Unstar sends models.opencode null", async () => {
		let settings: Record<string, unknown> = {
			harness: "opencode",
			favourites: [],
			models: { opencode: STARRED },
		};
		const sent: unknown[] = [];
		const app = await renderWithApp(
			<TooltipProvider>
				<ModelsSection agent={agent} />
			</TooltipProvider>,
			{
				api: {
					"settings.harnesses.getHarnesses": { harnesses: [agent] },
					"settings.harnesses.getSettings": () => settings,
					"settings.harnesses.updateSettings": ({ body }) => {
						sent.push(body);
						settings = { ...settings, models: {} };
						return settings;
					},
				},
			},
		);
		const stars = () =>
			Array.from(
				app.container.querySelectorAll<HTMLButtonElement>(
					"[data-testid=agent-model-star]",
				),
			);
		const settle = async () => {
			await waitForUi(() => {
				expect(
					app.queryClient.isFetching() + app.queryClient.isMutating(),
				).toBe(0);
			});
			// React Query notifies on a 0ms timer; that tick ends inside act.
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		};
		await settle();
		// The description names the star once settings have loaded.
		expect(app.container.textContent).toContain("uses the starred one");
		expect(stars().map((s) => s.getAttribute("aria-label"))).toEqual([
			"Unstar Big Pickle",
		]);
		expect(stars()[0]?.getAttribute("aria-pressed")).toBe("true");
		expect(app.container.textContent).not.toContain("First Listed");
		expect(app.container.textContent).not.toContain("opencode/first-listed");

		await act(async () => stars()[0]?.click());
		await settle();
		expect(sent).toEqual([{ models: { opencode: null } }]);
	});
});

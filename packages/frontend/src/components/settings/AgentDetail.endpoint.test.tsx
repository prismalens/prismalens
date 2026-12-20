// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { renderWithApp } from "@/test/render";
import { ModelsSection } from "./AgentDetail";

const NOTE =
	"Claude Code’s ANTHROPIC_BASE_URL points at another endpoint than Anthropic’s, so these bundled Claude models may not be served there.";

const agent = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude",
	installed: true,
	modelVia: "acp",
	envModel: null,
	checked: null,
	models: {
		source: "catalogue",
		asOf: "",
		endpointNote: NOTE,
		entries: [{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }],
	},
} as unknown as HarnessStatus;

describe("Models when Claude Code points at another endpoint", () => {
	it("keeps each bundled model, marks it May not be served, and says why once", async () => {
		const app = await renderWithApp(
			<TooltipProvider>
				<ModelsSection agent={agent} />
			</TooltipProvider>,
			{
				api: {
					"settings.harnesses.getHarnesses": { harnesses: [agent] },
					"settings.harnesses.getSettings": {
						harness: "claude-code",
						favourites: [],
						models: {},
					},
				},
			},
		);
		await act(async () => {
			await vi.waitFor(() => expect(app.queryClient.isFetching()).toBe(0));
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		const row = app.container.querySelector(
			"[data-testid='agent-model-claude-sonnet-5-5']",
		);
		expect(row?.textContent).toContain("claude-sonnet-5-5 · May not be served");
		expect(app.container.textContent?.split(NOTE).length).toBe(2);
	});
});

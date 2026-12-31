// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThreadTitleOptions } from "./ModelsSettings";

const h = vi.hoisted(() => ({ entries: [] as object[] }));

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: [
				{
					id: "claude-code",
					label: "Claude Code",
					runnable: true,
					installed: true,
					modelVia: "acp",
					envModel: null,
					checked: null,
					providerKeys: [],
					envVars: [],
					models: { source: "harness", asOf: "", entries: h.entries },
				},
			],
			selection: { harness: "claude-code" },
		},
		isLoading: false,
		isError: false,
	}),
	useHarnessSettings: () => ({ data: { models: {} }, isLoading: false }),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn(), isPending: false }),
	useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const big = { id: "opus", name: "Opus 5.5", status: null };
const tiny = { id: "haiku", name: "Haiku 5.5", status: null };

/** The Model chip's words, and the rows its list ticks. */
async function modelChip(entries: object[]) {
	h.entries = entries;
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () =>
		root.render(
			<TooltipProvider>
				<ThreadTitleOptions />
			</TooltipProvider>,
		),
	);
	const chip = host.querySelector(
		"[data-testid=agent-picker]",
	) as HTMLButtonElement;
	const words = chip.getAttribute("aria-label");
	await act(async () => chip.click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const ticked = Array.from(
		document.body.querySelectorAll("[data-testid=model-option]"),
	)
		.filter((row) => row.querySelector("[aria-label=Current]"))
		.map((row) => row.textContent);
	await act(async () => root.unmount());
	document.body.innerHTML = "";
	return { words, ticked };
}

describe("Thread titles model", () => {
	it("names the naming model on the chip and ticks its row", async () => {
		expect(await modelChip([big, { ...tiny, naming: true }])).toEqual({
			words: "Model: Haiku 5.5 · via Claude Code",
			ticked: ["Haiku 5.5"],
		});
	});

	it("reads None and ticks no row when the agent lists no naming or small model", async () => {
		expect(await modelChip([big])).toEqual({
			words: "Model: None · via Claude Code",
			ticked: [],
		});
	});
});

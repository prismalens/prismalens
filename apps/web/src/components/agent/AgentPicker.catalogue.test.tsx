// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ModelChip } from "./AgentPicker";

// OpenCode before it has reported its own list: the server falls back to the bundled catalogue.
const opencode: HarnessStatus = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	runnable: true,
	tested: null,
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: {
		source: "catalogue",
		asOf: "2026-10-01",
		entries: [
			{ id: "opencode/stale-one", name: "Stale One", status: null },
			{ id: "opencode/stale-two", name: "Stale Two", status: null },
		],
	},
	checked: null,
};

let settings: Record<string, unknown> = {};

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: { harnesses: [opencode], selection: { harness: "opencode" } },
		isLoading: false,
		isError: false,
	}),
	useHarnessSettings: () => ({ data: settings, isLoading: false }),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn(), isPending: false }),
	useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	document.body.innerHTML = "";
});

async function openPickerRows() {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	cleanup = async () => act(async () => root.unmount());
	await act(async () =>
		root.render(
			<TooltipProvider>
				<ModelChip harness={opencode} model="" onPick={vi.fn()} />
			</TooltipProvider>,
		),
	);
	const trigger = host.querySelector<HTMLButtonElement>(
		"[data-testid=agent-picker]",
	);
	if (!trigger) throw new Error("model chip did not render");
	await act(async () => trigger.click());
	if (!document.body.querySelector("[data-testid=rail-starred]"))
		throw new Error("picker did not open");
	return Array.from(
		document.body.querySelectorAll("[data-testid=model-option]"),
		(row) => row.textContent,
	);
}

describe("OpenCode's model picker before the agent reports its own list", () => {
	it("offers no bundled catalogue model", async () => {
		settings = { harness: "opencode", models: {} };
		expect(await openPickerRows()).toEqual([]);
	});

	it("still offers the person's custom model, and only that", async () => {
		settings = {
			harness: "opencode",
			models: {},
			customModels: {
				opencode: [{ id: "my/own-model", name: "My Own Model" }],
			},
		};
		expect(await openPickerRows()).toEqual(["My Own Model"]);
	});
});

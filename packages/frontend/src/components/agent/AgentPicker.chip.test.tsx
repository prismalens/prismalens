// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EffortChip, ModelChip } from "./AgentPicker";

const h = vi.hoisted(() => ({ check: vi.fn() }));

const GOOGLE_MODEL = "google/gemini-4-neon";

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
		source: "harness",
		asOf: "",
		entries: [{ id: GOOGLE_MODEL, name: "Google/Gemini 4 Neon", status: null }],
	},
	checked: null,
};

let mockHarnesses: HarnessStatus[] = [opencode];

let mockSettings: Record<string, unknown> = {
	harness: "opencode",
	models: {},
};

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: mockHarnesses,
			selection: { harness: "opencode" },
		},
		isLoading: false,
		isError: false,
	}),
	useHarnessSettings: () => ({
		data: mockSettings,
		isLoading: false,
	}),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn(), isPending: false }),
	useCheckHarness: () => ({ mutate: h.check, isPending: false }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("ModelChip", () => {
	it("warns on a legacy training model but not a current model without training", async () => {
		const previous = opencode.models.entries;
		opencode.models.entries = [
			{ id: "old-model", name: "Old Model", status: "legacy", training: true },
			{ id: "current-model", name: "Current Model", status: "current" },
		];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<ModelChip harness={opencode} model="old-model" onPick={vi.fn()} />
					</TooltipProvider>,
				),
			);
			await act(async () =>
				(
					host.querySelector("[data-testid=agent-picker]") as HTMLButtonElement
				).click(),
			);
			const rows = Array.from(
				document.body.querySelectorAll("[data-testid=model-option]"),
			);
			const old = rows.find((row) => row.textContent?.includes("Old Model"));
			const current = rows.find((row) =>
				row.textContent?.includes("Current Model"),
			);
			expect(
				old
					?.querySelector('[aria-label="Trains on your prompts"]')
					?.getAttribute("aria-label"),
			).toBe("Trains on your prompts");
			expect(current?.textContent).toBe("Current Model");
			expect(
				current?.querySelector('[aria-label="Trains on your prompts"]'),
			).toBeNull();
		} finally {
			await act(async () => root.unmount());
			opencode.models.entries = previous;
			document.body.innerHTML = "";
		}
	});
	it("shows the Google logo, not the OpenCode logo, for OpenCode on a google model", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		act(() =>
			createRoot(host).render(
				<ModelChip harness={opencode} model={GOOGLE_MODEL} onPick={vi.fn()} />,
			),
		);
		const logos = host.querySelectorAll("[data-testid=agent-logo]");
		expect(logos).toHaveLength(1);
		expect(logos[0]?.getAttribute("data-brand")).toBe("google");
		expect(host.querySelector("[data-testid=maker-lettermark]")).toBeNull();
	});

	it("names the agent the model runs on after the model, so a maker's mark is never alone", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		act(() =>
			createRoot(host).render(
				<ModelChip harness={opencode} model={GOOGLE_MODEL} onPick={vi.fn()} />,
			),
		);
		expect(
			host
				.querySelector("[data-testid=agent-picker]")
				?.getAttribute("aria-label"),
		).toBe("Model: Gemini 4 Neon · via OpenCode");
	});

	it("names a custom model by the person's name, on the chip and on its rows", async () => {
		mockSettings = {
			harness: "opencode",
			models: { opencode: "gw-a" },
			customModels: { opencode: [{ id: "gw-a", name: "Gateway A" }] },
		};
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<ModelChip harness={opencode} model="gw-a" onPick={vi.fn()} />
					</TooltipProvider>,
				),
			);
			const chip = host.querySelector(
				"[data-testid=agent-picker]",
			) as HTMLButtonElement;
			expect(chip.getAttribute("aria-label")).toBe(
				"Model: Gateway A \u00b7 via OpenCode",
			);
			await act(async () => chip.click());
			const rows = () =>
				Array.from(
					document.body.querySelectorAll("[data-testid=model-option]"),
				).map((r) => r.textContent);
			expect(rows()).toEqual(["Gateway A", "Gemini 4 Neon"]);
			await act(async () =>
				(
					document.body.querySelector(
						"[data-testid=rail-starred]",
					) as HTMLButtonElement
				).click(),
			);
			expect(rows()).toEqual(["Gateway A"]);
		} finally {
			await act(async () => root.unmount());
			mockSettings = { harness: "opencode", models: {} };
			document.body.innerHTML = "";
		}
	});

	it("on a schedule, a runnable Cursor (legacy) lists no model, says Interactive use only, and Starred keeps only OpenCode", async () => {
		const cursor: HarnessStatus = {
			...opencode,
			id: "cursor",
			label: "Cursor",
			binary: "cursor-agent",
			models: {
				source: "harness",
				asOf: "",
				entries: [{ id: "cursor-fast", name: "Cursor Fast", status: null }],
			},
		};
		mockHarnesses = [cursor, opencode];
		mockSettings = {
			harness: "opencode",
			models: { cursor: "cursor-fast", opencode: GOOGLE_MODEL },
		};
		const onPick = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<ModelChip harness={cursor} model="" onPick={onPick} scheduled />
					</TooltipProvider>,
				),
			);
			await act(async () =>
				(
					host.querySelector("[data-testid=agent-picker]") as HTMLButtonElement
				).click(),
			);
			// The full explanation stays on ScheduleDialog.
			expect(
				Array.from(document.body.querySelectorAll("*"))
					.filter((el) => el.children.length === 0)
					.map((el) => el.textContent),
			).toContain("Interactive use only");
			expect(document.body.textContent).not.toContain(
				"terms don't allow automated use",
			);
			const rows = () =>
				Array.from(
					document.body.querySelectorAll("[data-testid=model-option]"),
				).map((r) => r.textContent);
			expect(rows()).not.toContain("Cursor Fast");
			await act(async () =>
				(
					document.body.querySelector(
						"[data-testid=rail-starred]",
					) as HTMLButtonElement
				).click(),
			);
			expect(rows()).toEqual(["Gemini 4 Neon"]);
			expect(onPick).not.toHaveBeenCalled();
		} finally {
			await act(async () => root.unmount());
			mockHarnesses = [opencode];
			mockSettings = { harness: "opencode", models: {} };
			host.remove();
			document.body.innerHTML = "";
		}
	});

	describe("an isolated instance", () => {
		type IsolatedHarness = HarnessStatus & { agentInstance: string };

		const openIsolated = async (isolated: IsolatedHarness) => {
			const host = document.createElement("div");
			document.body.appendChild(host);
			const root = createRoot(host);
			await act(async () =>
				root.render(
					<TooltipProvider>
						<ModelChip harness={isolated} model="" onPick={vi.fn()} />
					</TooltipProvider>,
				),
			);
			await act(async () =>
				(
					host.querySelector("[data-testid=agent-picker]") as HTMLButtonElement
				).click(),
			);
			return async () => {
				await act(async () => root.unmount());
				host.remove();
				document.body.innerHTML = "";
			};
		};

		it("lists the models its own login offered, not the external login's list", async () => {
			h.check.mockReset();
			const isolated: IsolatedHarness = {
				...opencode,
				agentInstance: "work",
				models: {
					source: "harness",
					asOf: "",
					entries: [
						{ id: "work/alpha", name: "Work Alpha", status: null },
						{ id: "work/beta", name: "Work Beta", status: null },
					],
				},
			};
			const close = await openIsolated(isolated);
			try {
				expect(
					Array.from(
						document.body.querySelectorAll("[data-testid=model-option]"),
					).map((row) => row.textContent),
				).toEqual(["Work Alpha", "Work Beta"]);
			} finally {
				await close();
			}
		});

		it("asks for a check of that instance when its list is empty and unchecked", async () => {
			h.check.mockReset();
			const isolated: IsolatedHarness = {
				...opencode,
				agentInstance: "work",
				models: { source: "harness", asOf: "", entries: [] },
				checked: null,
			};
			const close = await openIsolated(isolated);
			try {
				const pending = document.body.querySelector(
					"[data-testid=model-pending]",
				) as HTMLButtonElement | null;
				if (!pending) throw new Error("model-pending button not rendered");
				expect(
					document.body.querySelectorAll("[data-testid=model-option]"),
				).toHaveLength(0);
				await act(async () => pending.click());
				expect(h.check.mock.calls).toEqual([
					[{ id: "opencode", agentInstance: "work" }],
				]);
			} finally {
				await close();
			}
		});
	});

	it("shows the OpenCode logo when the model names no maker", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		act(() =>
			createRoot(host).render(
				<ModelChip
					harness={opencode}
					model="fixture-current"
					onPick={vi.fn()}
				/>,
			),
		);
		const logos = host.querySelectorAll("[data-testid=agent-logo]");
		expect(logos).toHaveLength(1);
		expect(logos[0]?.getAttribute("data-brand")).toBe("opencode");
		expect(host.querySelector("[data-testid=maker-lettermark]")).toBeNull();
	});

	it("offers the context window on Claude Code without effort levels, and picking 1M calls onModel with [1m]", async () => {
		const claudeNoEfforts: HarnessStatus = {
			...opencode,
			id: "claude-code",
			label: "Claude Code",
			binary: "claude",
			models: {
				source: "harness",
				asOf: "",
				entries: [
					{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null },
				],
			},
			checked: {
				at: "",
				outcome: "answers-acp",
				detail: "answers ACP",
				version: null,
				companionVersion: null,
				servedModel: "claude-sonnet-5-5",
				effort: null,
				modes: null,
				efforts: [],
				images: true,
				sandbox: null,
			},
		};
		const onModel = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<EffortChip
							harness={claudeNoEfforts}
							model=""
							effort={null}
							onEffort={vi.fn()}
							onModel={onModel}
						/>
					</TooltipProvider>,
				),
			);
			const chip = host.querySelector(
				"[data-testid=effort-chip]",
			) as HTMLButtonElement;
			expect(chip.getAttribute("data-locked")).toBeNull();
			await act(async () => chip.click());
			await act(async () => {
				await vi.dynamicImportSettled();
			});
			const option = Array.from(
				document.body.querySelectorAll<HTMLElement>(
					"[data-testid=window-option]",
				),
			).find((el) => el.textContent?.includes("1M"));
			if (!option) throw new Error("1M window-option not rendered");
			await act(async () => option.click());
			expect(onModel).toHaveBeenCalledTimes(1);
			expect(onModel.mock.calls[0]?.[0]).toBe("claude-sonnet-5-5[1m]");
		} finally {
			await act(async () => root.unmount());
			host.remove();
			document.body.innerHTML = "";
		}
	});
});

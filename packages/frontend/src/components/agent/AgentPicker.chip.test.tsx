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

let mockSelection: { harness: string; pinnedBy?: string } = {
	harness: "opencode",
};

let mockSettings: Record<string, unknown> = {
	harness: "opencode",
	models: {},
};

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: mockHarnesses,
			selection: mockSelection,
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

const brands = (el: Element) =>
	Array.from(el.querySelectorAll("[data-testid=agent-logo]")).map((logo) =>
		logo.getAttribute("data-brand"),
	);

const entry = (id: string, name: string) => ({ id, name, status: null });

const agent = (
	id: HarnessStatus["id"],
	label: string,
	entries: HarnessStatus["models"]["entries"],
	extra: Partial<HarnessStatus> = {},
): HarnessStatus => ({
	...opencode,
	id,
	label,
	models: { source: "harness", asOf: "", entries },
	...extra,
});

const openAgent = () =>
	agent("opencode", "OpenCode", [
		entry("anthropic/claude-sonnet-5-5", "Anthropic/Sonnet 5.5"),
		entry(GOOGLE_MODEL, "Google/Gemini 4 Neon"),
	]);
const claudeAgent = () =>
	agent("claude-code", "Claude Code", [
		entry("claude-sonnet-5-5", "Sonnet 5.5"),
		entry("claude-opus-5-5", "Opus 5.5"),
	]);
const codexAgent = (extra: Partial<HarnessStatus> = {}) =>
	agent(
		"codex",
		"Codex",
		[
			entry("sonnet-shown", "Sonnet Shown"),
			entry("sonnet-hidden", "Sonnet Hidden"),
		],
		extra,
	);

async function openChip(
	harness: HarnessStatus,
	props: { onPick?: () => void; scheduled?: boolean } = {},
) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () =>
		root.render(
			<TooltipProvider>
				<ModelChip
					harness={harness}
					model=""
					onPick={props.onPick ?? vi.fn()}
					scheduled={props.scheduled}
				/>
			</TooltipProvider>,
		),
	);
	await act(async () =>
		(
			host.querySelector("[data-testid=agent-picker]") as HTMLButtonElement
		).click(),
	);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	return async () => {
		await act(async () => root.unmount());
		mockHarnesses = [opencode];
		mockSettings = { harness: "opencode", models: {} };
		mockSelection = { harness: "opencode" };
		document.body.innerHTML = "";
	};
}

const searchInput = () => {
	const input = document.body.querySelector<HTMLInputElement>(
		"[data-testid=picker-search]",
	);
	if (!input) throw new Error("picker search not rendered");
	return input;
};

const type = async (text: string) => {
	const input = searchInput();
	const set = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
};

const modelRows = () =>
	Array.from(
		document.body.querySelectorAll<HTMLElement>("[data-testid=model-option]"),
	);

/** Each row as [its group's heading, its name, the marks it draws]. */
const listed = () =>
	modelRows().map((row) => [
		row.closest("[cmdk-group]")?.querySelector("[cmdk-group-heading]")
			?.textContent,
		row.textContent,
		brands(row),
	]);

describe("ModelChip", () => {
	it("marks every row of the shown agent with that agent, whoever makes the model", async () => {
		mockHarnesses = [openAgent()];
		const close = await openChip(openAgent());
		try {
			expect(modelRows().map((r) => [r.textContent, brands(r)])).toEqual([
				["Sonnet 5.5", ["opencode"]],
				["Gemini 4 Neon", ["opencode"]],
			]);
		} finally {
			await close();
		}
	});

	it("searches all models from one agent's tile, groups a shared name under each agent with its mark, and clearing returns to the tile", async () => {
		mockHarnesses = [openAgent(), claudeAgent()];
		const close = await openChip(openAgent());
		try {
			expect(searchInput().placeholder).toBe("Search all models");
			const before = listed();
			expect(before.map((r) => r[1])).toEqual(["Sonnet 5.5", "Gemini 4 Neon"]);
			await type("sonnet");
			expect(listed()).toEqual([
				["OpenCode", "Sonnet 5.5", ["opencode"]],
				["Claude Code", "Sonnet 5.5", ["claude-code"]],
			]);
			await type("");
			expect(listed()).toEqual(before);
		} finally {
			await close();
		}
	});

	it("searches all models from the Starred tile, including ones not starred", async () => {
		mockHarnesses = [openAgent(), claudeAgent()];
		const close = await openChip(openAgent());
		try {
			await act(async () =>
				(
					document.body.querySelector(
						"[data-testid=rail-starred]",
					) as HTMLButtonElement
				).click(),
			);
			expect(modelRows()).toHaveLength(0);
			expect(searchInput().placeholder).toBe("Search all models");
			await type("opus");
			expect(listed()).toEqual([["Claude Code", "Opus 5.5", ["claude-code"]]]);
		} finally {
			await close();
		}
	});

	it("picking another agent's search result calls onPick with that agent and model", async () => {
		const claude = claudeAgent();
		mockHarnesses = [openAgent(), claude];
		const onPick = vi.fn();
		const close = await openChip(openAgent(), { onPick });
		try {
			await type("opus");
			const row = modelRows()[0];
			if (!row) throw new Error("no search result to pick");
			await act(async () => row.click());
			expect(onPick.mock.calls).toEqual([[claude, "claude-opus-5-5"]]);
		} finally {
			await close();
		}
	});

	it("search leaves out hidden models, Off agents and agents that can't run", async () => {
		mockHarnesses = [
			openAgent(),
			codexAgent(),
			claudeAgent(),
			agent("grok", "Grok Build", [entry("sonnet-grok", "Sonnet Grok")], {
				runnable: false,
			}),
		];
		mockHarnesses[2] = { ...claudeAgent(), off: true };
		mockSettings = {
			harness: "opencode",
			models: {},
			hiddenModels: { codex: ["sonnet-hidden"] },
		};
		const close = await openChip(openAgent());
		try {
			await type("sonnet");
			expect(listed()).toEqual([
				["OpenCode", "Sonnet 5.5", ["opencode"]],
				["Codex", "Sonnet Shown", ["codex"]],
			]);
		} finally {
			await close();
		}
	});

	it("search under an env pin finds only the pinned agent's models", async () => {
		mockHarnesses = [openAgent(), claudeAgent()];
		mockSelection = { harness: "opencode", pinnedBy: "env" };
		const close = await openChip(openAgent());
		try {
			expect(searchInput().placeholder).toBe("Search all models");
			await type("sonnet");
			expect(listed()).toEqual([["OpenCode", "Sonnet 5.5", ["opencode"]]]);
		} finally {
			await close();
		}
	});

	it("search on a schedule leaves out an interactive-only agent", async () => {
		mockHarnesses = [
			openAgent(),
			agent("cursor", "Cursor (legacy)", [
				entry("sonnet-cursor", "Sonnet Cursor"),
			]),
			claudeAgent(),
		];
		const close = await openChip(openAgent(), { scheduled: true });
		try {
			await type("sonnet");
			expect(listed()).toEqual([
				["OpenCode", "Sonnet 5.5", ["opencode"]],
				["Claude Code", "Sonnet 5.5", ["claude-code"]],
			]);
		} finally {
			await close();
		}
	});

	it("keeps the first listing's name and training warning for duplicate model IDs when browsing and searching", async () => {
		const h = agent("opencode", "OpenCode", [
			{ ...entry("shared", "First"), training: true },
			entry("shared", "Second"),
		]);
		mockHarnesses = [h];
		const close = await openChip(h);
		const warnings = () =>
			modelRows().map((row) => [
				row.textContent,
				row
					.querySelector('[aria-label="Trains on your prompts"]')
					?.getAttribute("aria-label"),
			]);
		try {
			expect(warnings()).toEqual([["First", "Trains on your prompts"]]);
			await type("shared");
			expect(warnings()).toEqual([["First", "Trains on your prompts"]]);
		} finally {
			await close();
		}
	});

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
	it("marks a Gemini chip with the OpenCode agent that runs it", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		act(() =>
			createRoot(host).render(
				<ModelChip harness={opencode} model={GOOGLE_MODEL} onPick={vi.fn()} />,
			),
		);
		expect(brands(host)).toEqual(["opencode"]);
	});

	it("names the running agent after the model in the chip label", () => {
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

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AgentInstance,
	AgentInstanceSchema,
	type CustomModel,
	type HarnessStatus,
} from "@prismalens/wire";
import type { AccessLevel, HarnessId } from "@prismalens/wire/config/harness";
import {
	QueryClient,
	QueryClientProvider,
	useMutation,
} from "@tanstack/react-query";
import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDetail } from "./AgentDetail";
import { instanceState } from "./AgentInstances";
import { parseArgs } from "./runtime-fields";

const mutateSpy = vi.fn();
let mockSaving = false;
let mockSettings: Record<string, unknown> = { harness: "claude-code" };
let mockSelection: { harness?: string } = { harness: "claude-code" };
const mutateAsyncSpy = vi.fn();
const createInstanceSpy = vi.fn(async () => ({}));
const checkInstanceSpy = vi.fn(
	async (_input: { id: HarnessId; agentInstance?: string }) => ({}),
);
const mutationClient = new QueryClient();
let mockInstances: AgentInstance[] = [];

const mockHarnesses: HarnessStatus[] = [
	{
		id: "claude-code",
		label: "Claude Code",
		binary: "claude",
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
		models: { source: "harness", asOf: "", entries: [] },
		checked: null,
	},
	{
		id: "codex",
		label: "Codex",
		binary: "codex",
		installed: false,
		runnable: false,
		tested: null,
		install: "npm i -g @openai/codex",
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
		models: { source: "harness", asOf: "", entries: [] },
		checked: null,
	},
	{
		id: "opencode",
		label: "OpenCode",
		binary: "opencode",
		installed: false,
		runnable: false,
		tested: null,
		install: "npm i -g opencode",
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
		models: { source: "harness", asOf: "", entries: [] },
		checked: null,
	},
];

vi.mock("@/lib/api/hooks", () => ({
	useRemoveAgentInstance: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useUpdateAgentInstance: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useCreateAgentInstance: () => ({
		mutateAsync: createInstanceSpy,
		isPending: false,
	}),
	useHarnesses: () => ({
		data: {
			harnesses: mockHarnesses,
			instances: mockInstances,
			selection: mockSelection,
		},
		isLoading: false,
		isError: false,
		refetch: vi.fn(),
	}),
	useHarnessSettings: () => ({
		data: mockSettings,
		isLoading: false,
	}),
	useUpdateHarnessSettings: () => ({
		mutate: mutateSpy,
		mutateAsync: mutateAsyncSpy,
		isPending: mockSaving,
		error: null,
	}),
	useCheckHarness: () =>
		useMutation(
			{
				mutationFn: (input: Parameters<typeof checkInstanceSpy>[0]) =>
					checkInstanceSpy(input),
			},
			mutationClient,
		),
}));

const { stageSpy, checkHarnessSpy, invalidateSpy } = vi.hoisted(() => ({
	stageSpy: vi.fn(),
	checkHarnessSpy: vi.fn(async () => ({})),
	invalidateSpy: vi.fn(async () => {}),
}));
vi.mock("@tanstack/react-query", async (original) => ({
	...(await original<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ invalidateQueries: invalidateSpy }),
}));
vi.mock("@/lib/api/orpc-client", async () => {
	const { createTanstackQueryUtils } = await import("@orpc/tanstack-query");
	const nothing = async () => ({ cli: null, adapter: null, jobs: [] });
	return {
		client: { settings: { harnesses: { checkHarness: checkHarnessSpy } } },
		orpc: createTanstackQueryUtils({
			agents: {
				managed: {
					program: nothing,
					status: nothing,
					rollback: nothing,
					repair: nothing,
					remove: nothing,
				},
			},
			settings: {
				harnesses: {
					getSettings: async () => mockSettings,
					getHarnesses: async () => ({ harnesses: mockHarnesses }),
				},
			},
		}),
	};
});
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
}));
vi.mock("@/lib/terminal/store", () => ({
	terminalStore: { stage: stageSpy },
	useTerminalState: (pick: (s: { hosts: number }) => unknown) =>
		pick({ hosts: 1 }),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		search,
		...rest
	}: {
		children: React.ReactNode;
		to: string;
		search?: Record<string, string>;
	}) => (
		<a href={`${to}?${new URLSearchParams(search).toString()}`} {...rest}>
			{children}
		</a>
	),
}));

let mockChoice = {
	effective: mockHarnesses[0],
	model: "",
	efforts: {} as Record<string, string | null>,
	axes: {
		accessLevels: {} as Partial<Record<HarnessId, AccessLevel>>,
	},
	setting: "claude-code",
	customModels: { "claude-code": ["gw-a"] } as Record<
		string,
		(string | CustomModel)[]
	>,
	hiddenModels: {} as Record<string, string[]>,
	modelOrder: {} as Record<string, string[]>,
	models: {} as Record<string, string>,
	isLoading: false,
	isError: false,
};

vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	AgentLimitsRow: () => null,
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => mockChoice,
	modelName: (_h: unknown, id: string) => id,
	agentCurrentModel: () => null,
	AgentModelPicker: () => <div data-testid="stub-agent-model-picker" />,
	EffortChip: () => <div data-testid="stub-effort-chip" />,
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

// Pointer and layout APIs happy-dom lacks for Radix dialogs.
if (typeof Element.prototype.hasPointerCapture === "undefined") {
	Element.prototype.hasPointerCapture = () => false;
}
if (typeof Element.prototype.setPointerCapture === "undefined") {
	Element.prototype.setPointerCapture = () => {};
}
if (typeof Element.prototype.releasePointerCapture === "undefined") {
	Element.prototype.releasePointerCapture = () => {};
}
if (typeof Element.prototype.scrollIntoView === "undefined") {
	Element.prototype.scrollIntoView = () => {};
}

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	const bare = createRoot(container);
	root = {
		render: (ui) =>
			bare.render(
				<QueryClientProvider client={mutationClient}>{ui}</QueryClientProvider>,
			),
		unmount: () => bare.unmount(),
	};
	mutateSpy.mockClear();
	mutateAsyncSpy.mockClear();
	mutateAsyncSpy.mockResolvedValue(undefined);
	mockChoice = {
		effective: mockHarnesses[0],
		model: "",
		efforts: {},
		axes: {
			accessLevels: {},
		},
		setting: "claude-code",
		customModels: { "claude-code": ["gw-a"] },
		hiddenModels: {},
		modelOrder: {},
		models: {},
		isLoading: false,
		isError: false,
	};
	mockSettings = { harness: "claude-code" };
	mockSelection = { harness: "claude-code" };
	mockInstances = [];
	createInstanceSpy.mockClear();
	checkInstanceSpy.mockReset();
	mutationClient.clear();
	mockHarnesses[1].added = false;
	mockHarnesses[1].off = false;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	for (const el of Array.from(
		document.body.querySelectorAll(
			'[data-float="dialog"], [data-float="scrim"]',
		),
	)) {
		el.parentElement?.remove();
	}
});

describe("AgentDetail custom models (#673 w57, moved here by #907)", () => {
	it("lists gw-a as added by you", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});

		const row = container.querySelector('[data-testid="agent-model-gw-a"]');
		expect(row).not.toBeNull();
		expect(row?.textContent).toContain("Added by you");
	});

	it("types ' gw-b ' and submits, calling mutate with trimmed list", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});

		const input = container.querySelector(
			'[data-testid="custom-model-input"]',
		) as HTMLInputElement | null;
		expect(input).not.toBeNull();

		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, " gw-b ");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});

		const form = input?.closest("form");
		expect(form).not.toBeNull();

		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(mutateSpy).toHaveBeenCalledTimes(1);
		expect(mutateSpy).toHaveBeenCalledWith(
			{ customModels: { "claude-code": ["gw-a", "gw-b"] } },
			expect.anything(),
		);
	});

	it("submitting duplicate 'gw-a' sends nothing and says why", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});

		const input = container.querySelector(
			'[data-testid="custom-model-input"]',
		) as HTMLInputElement | null;
		expect(input).not.toBeNull();

		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, "gw-a");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});

		const form = input?.closest("form");
		expect(form).not.toBeNull();

		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(mutateSpy).not.toHaveBeenCalled();
		expect(
			container.querySelector('[data-testid="custom-model-error"]')
				?.textContent,
		).toBe("gw-a is already in the list.");
	});

	it("clicking remove opens dialog and cancel sends nothing", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});

		const removeButton = container.querySelector(
			'[data-testid="custom-model-remove"]',
		) as HTMLButtonElement | null;
		expect(removeButton).not.toBeNull();

		await act(async () => {
			removeButton?.click();
		});

		const dialog = document.body.querySelector('[data-float="dialog"]');
		expect(dialog).not.toBeNull();
		expect(dialog?.textContent).toContain("Remove this custom model?");

		const cancelButton = Array.from(
			document.body.querySelectorAll("button"),
		).find((b) => b.textContent?.trim() === "Cancel");
		expect(cancelButton).toBeDefined();

		await act(async () => {
			cancelButton?.click();
		});

		expect(mutateAsyncSpy).not.toHaveBeenCalled();
		expect(mutateSpy).not.toHaveBeenCalled();
	});

	it("clicking remove and confirming calls mutateAsync with model removed", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});

		const removeButton = container.querySelector(
			'[data-testid="custom-model-remove"]',
		) as HTMLButtonElement | null;
		expect(removeButton).not.toBeNull();

		await act(async () => {
			removeButton?.click();
		});

		const confirmButton = Array.from(
			document.body.querySelectorAll("button"),
		).find((b) => b.textContent?.trim() === "Remove");
		expect(confirmButton).toBeDefined();

		await act(async () => {
			confirmButton?.click();
		});

		expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);
		expect(mutateAsyncSpy).toHaveBeenCalledWith({
			customModels: { "claude-code": [] },
		});
	});
});

const typeInto = async (input: HTMLInputElement | null, value: string) => {
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});
};

describe("AgentDetail models (#907)", () => {
	it("hides a model, reorders it, and toggles all with one button", async () => {
		mockHarnesses[0].models = {
			source: "harness",
			asOf: "",
			entries: [
				{ id: "default", name: "Default (recommended)", status: null },
				{ id: "opus", name: "Opus", status: null },
				{ id: "sonnet", name: "Sonnet", status: null },
			],
		};
		try {
			await act(async () => {
				root.render(<AgentDetail id="claude-code" />);
			});
			expect(
				container.querySelector('[data-testid="agent-model-default"]'),
			).toBeNull();
			expect(
				container.querySelector('[data-testid="agent-models-count"]')
					?.textContent,
			).toBe("3 of 3 shown");
			const up = container.querySelector(
				'[aria-label="Move gw-a up"]',
			) as HTMLButtonElement;
			expect(up.disabled).toBe(true);
			await act(async () => {
				(
					container.querySelector(
						'[aria-label="Move sonnet up"]',
					) as HTMLButtonElement
				).click();
			});
			expect(mutateSpy).toHaveBeenLastCalledWith({
				modelOrder: { "claude-code": ["gw-a", "sonnet", "opus"] },
			});
			await act(async () => {
				(
					container.querySelector(
						'[aria-label="Show opus in the picker"]',
					) as HTMLButtonElement
				).click();
			});
			expect(mutateSpy).toHaveBeenLastCalledWith({
				hiddenModels: { "claude-code": ["opus"] },
			});
			const toggle = container.querySelector(
				'[data-testid="agent-models-toggle-all"]',
			) as HTMLButtonElement;
			expect(toggle.textContent).toBe("Hide all");
			await act(async () => toggle.click());
			expect(mutateSpy).toHaveBeenLastCalledWith({
				hiddenModels: { "claude-code": ["gw-a", "opus", "sonnet"] },
			});
			// One star per agent: the model a run uses with none picked (#907).
			expect(container.textContent).not.toContain("Default");
			await act(async () => {
				(
					container.querySelector(
						'[aria-label="Star sonnet"]',
					) as HTMLButtonElement
				).click();
			});
			expect(mutateSpy).toHaveBeenLastCalledWith({
				models: { "claude-code": "sonnet" },
			});
		} finally {
			mockHarnesses[0].models = { source: "harness", asOf: "", entries: [] };
		}
	});
});

describe("AgentDetail header (#911)", () => {
	it("carries the state word, the check's detail and OpenCode's permission note", async () => {
		await act(async () => {
			root.render(<AgentDetail id="opencode" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-state"]')
				?.textContent,
		).toBeTruthy();
		expect(
			container
				.querySelector('[data-testid="harness-opencode-asks"]')
				?.textContent?.replace(/\s+/g, " ")
				.trim(),
		).toBe(
			"A run sets each tool's default rule to match its permission level. Your other rules in opencode.json stay as they are.",
		);
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		expect(
			container.querySelector('[data-testid="harness-opencode-asks"]'),
		).toBeNull();
	});
});

describe("AgentDetail last check that did not answer (#1171)", () => {
	it("states the detail and the time in the line itself, with nothing to hover or focus", async () => {
		mockHarnesses[0].checked = {
			at: "2026-11-20T10:00:00.000Z",
			outcome: "answers-acp",
			detail: "answers ACP",
			version: null,
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
			lastTry: {
				at: "2026-11-20T11:00:00.000Z",
				outcome: "no-answer",
				detail: "no answer in 10s",
			},
		};
		try {
			await act(async () => {
				root.render(<AgentDetail id="claude-code" />);
			});
			const line = container.querySelector(
				'[data-testid="agent-detail-last-try"]',
			);
			expect(line?.textContent).toContain("Last check timed out");
			expect(line?.textContent).toContain("no answer in 10s");
			expect(line?.hasAttribute("tabindex")).toBe(false);
		} finally {
			mockHarnesses[0].checked = null;
		}
	});
});

describe("AgentDetail runtime and environment (#907)", () => {
	it("says Overrides the environment only under a stored variable the host has too (#911)", async () => {
		mockHarnesses[0].envVars = [
			{ name: "ANTHROPIC_API_KEY", state: "set", inEnv: true },
			{ name: "ANTHROPIC_BASE_URL", state: "set", inEnv: false },
		];
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const overrides = (n: string) =>
			container.querySelector(
				`[data-testid="env-row-${n}"] [data-testid="env-overrides"]`,
			) !== null;
		expect(overrides("ANTHROPIC_API_KEY")).toBe(true);
		expect(overrides("ANTHROPIC_BASE_URL")).toBe(false);
		mockHarnesses[0].envVars = [];
	});

	it("warns under a stored API key only that a signed-in agent may use its own credential (#935)", async () => {
		// The note waits for a check that answered (#1171).
		mockHarnesses[0].checked = {
			at: "",
			outcome: "answers-acp",
			detail: "answers ACP",
			version: null,
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
		};
		mockHarnesses[0].envVars = [
			{ name: "ANTHROPIC_API_KEY", state: "set", inEnv: false },
			{ name: "HTTPS_PROXY", state: "set", inEnv: false },
			{ name: "ANTHROPIC_AUTH_TOKEN", state: "env", inEnv: false },
		];
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const warned = (n: string) =>
			container.querySelector(
				`[data-testid="env-row-${n}"] [data-testid="env-signin-warning"]`,
			) !== null;
		expect(warned("ANTHROPIC_API_KEY")).toBe(true);
		expect(warned("HTTPS_PROXY")).toBe(false);
		expect(warned("ANTHROPIC_AUTH_TOKEN")).toBe(false);
		mockHarnesses[0].envVars = [];
		mockHarnesses[0].checked = null;
	});

	it("names each variable Not set, Key set or From environment, never a value, and adds one as a password field", async () => {
		mockHarnesses[0].envVars = [
			{ name: "ANTHROPIC_API_KEY", state: "env", inEnv: false },
			{ name: "ANTHROPIC_AUTH_TOKEN", state: "unset", inEnv: false },
			{ name: "ANTHROPIC_BASE_URL", state: "set", inEnv: false },
		];
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const word = (n: string) =>
			container.querySelector(`[data-testid="env-state-${n}"]`)?.textContent;
		expect(word("ANTHROPIC_API_KEY")).toBe("From environment");
		expect(word("ANTHROPIC_AUTH_TOKEN")).toBe("Not set");
		expect(word("ANTHROPIC_BASE_URL")).toBe("Key set");
		// Only a stored value can be removed; the others offer Set.
		expect(
			container.querySelector(
				'[data-testid="env-row-ANTHROPIC_BASE_URL"] [data-testid="env-remove"]',
			),
		).not.toBeNull();
		await act(async () => {
			(
				container.querySelector(
					'[data-testid="env-row-ANTHROPIC_AUTH_TOKEN"] [data-testid="env-set"]',
				) as HTMLButtonElement
			).click();
		});
		expect(
			(container.querySelector('[data-testid="env-name"]') as HTMLInputElement)
				.value,
		).toBe("ANTHROPIC_AUTH_TOKEN");
		mockHarnesses[0].envVars = [];
		const value = container.querySelector(
			'[data-testid="env-value"]',
		) as HTMLInputElement;
		expect(value.type).toBe("password");
		// A name with no value can't be added; Remove is how a variable is cleared (#911).
		const addButton = () =>
			container.querySelector(
				'[data-testid="env-add-button"]',
			) as HTMLButtonElement;
		expect(addButton().disabled).toBe(true);
		expect(value.getAttribute("autocomplete")).toBe("off");
		await typeInto(
			container.querySelector('[data-testid="env-name"]'),
			"MY_KEY",
		);
		await typeInto(value, "s3cret");
		expect(addButton().disabled).toBe(false);
		await act(async () => {
			value.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(mutateAsyncSpy.mock.calls).toEqual([
			[{ env: { "claude-code": { MY_KEY: "s3cret" } } }],
		]);
	});

	it("adds no variable on Enter while the last change is still saving", async () => {
		mockHarnesses[0].envVars = [];
		mockSaving = true;
		mutateSpy.mockClear();
		try {
			await act(async () => {
				root.render(<AgentDetail id="claude-code" />);
			});
			await typeInto(
				container.querySelector('[data-testid="env-name"]'),
				"MY_KEY",
			);
			const value = container.querySelector(
				'[data-testid="env-value"]',
			) as HTMLInputElement;
			await typeInto(value, "s3cret");
			await act(async () => {
				value.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
				);
			});
			expect(mutateAsyncSpy).not.toHaveBeenCalled();
		} finally {
			mockSaving = false;
		}
	});

	it("saves a binary path on Enter", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const input = container.querySelector(
			'[data-testid="runtime-binary-input"]',
		) as HTMLInputElement;
		await typeInto(input, "/opt/claude/bin/claude");
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(mutateAsyncSpy.mock.calls).toEqual([
			[{ binaryPaths: { "claude-code": "/opt/claude/bin/claude" } }],
		]);
	});

	it.each([
		{
			field: "runtime-name",
			typed: "Work Claude",
			saved: { names: { "claude-code": "Work Claude" } },
		},
		{
			field: "runtime-launch-args",
			typed: '--add-dir "/a b" --verbose',
			saved: {
				launchArgs: { "claude-code": ["--add-dir", "/a b", "--verbose"] },
			},
		},
	])("saves $field on Enter", async ({ field, typed, saved }) => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const input = container.querySelector(
			`[data-testid="${field}-input"]`,
		) as HTMLInputElement;
		await typeInto(input, typed);
		await act(async () => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(mutateAsyncSpy.mock.calls).toEqual([[saved]]);
	});

	it("reads runtime fields only, with the reason, on a paired device", async () => {
		mockSettings = { ...mockSettings, canEditRuntime: false };
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const input = container.querySelector(
			'[data-testid="runtime-binary-input"]',
		) as HTMLInputElement;
		expect(input.readOnly).toBe(true);
		expect(container.textContent).toContain(
			"Only the owner can change what an agent runs.",
		);
		expect(container.querySelector('[data-testid="env-add"]')).toBeNull();
	});

	it("shows Remove from list only for added-only agents, and hides it when off, chosen, or binaryPath set (#1171)", async () => {
		mockHarnesses[1].added = true;
		mockHarnesses[1].off = false;
		mockSettings = { harness: "claude-code" };
		mockSelection = { harness: "claude-code" };

		await act(async () => {
			root.render(<AgentDetail id="codex" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-remove"]'),
		).not.toBeNull();

		mockHarnesses[1].off = true;
		await act(async () => {
			root.render(<AgentDetail id="codex" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-remove"]'),
		).toBeNull();

		mockHarnesses[1].off = false;
		mockSettings = { harness: "codex" };
		await act(async () => {
			root.render(<AgentDetail id="codex" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-remove"]'),
		).toBeNull();

		mockSettings = { harness: "claude-code" };
		mockSelection = { harness: "codex" };
		await act(async () => {
			root.render(<AgentDetail id="codex" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-remove"]'),
		).toBeNull();

		mockSelection = { harness: "claude-code" };
		mockSettings = {
			harness: "claude-code",
			binaryPaths: { codex: "/custom/codex" },
		};
		await act(async () => {
			root.render(<AgentDetail id="codex" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-remove"]'),
		).toBeNull();
	});

	it.each([
		{ saved: "nothing", model: false, state: "unset", removable: true },
		{ saved: "a model", model: true, state: "unset", removable: false },
		{ saved: "a set credential", model: false, state: "set", removable: false },
	] as const)(
		"an added, absent Cursor (legacy) with $saved saved: Remove from list offered is $removable",
		async ({ model, state, removable }) => {
			const codex = mockHarnesses[1];
			mockHarnesses.push({
				...codex,
				id: "cursor",
				label: "Cursor CLI (legacy)",
				binary: "cursor-agent",
				added: true,
				envVars: [{ name: "CURSOR_API_KEY", state, inEnv: false }],
			});
			mockSettings = {
				harness: "claude-code",
				models: model ? { cursor: "cursor-fast" } : {},
			};
			try {
				await act(async () => {
					root.render(<AgentDetail id="cursor" />);
				});
				expect(
					container.querySelector('[data-testid="agent-detail-use"]'),
				).not.toBeNull();
				expect(
					container.querySelector('[data-testid="agent-detail-remove-button"]')
						?.textContent ?? null,
				).toBe(removable ? "Remove from list" : null);
			} finally {
				mockHarnesses.pop();
			}
		},
	);

	it("toggling Use this agent switch PATCHes off (#1171)", async () => {
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const switchEl = container.querySelector(
			'[data-testid="agent-detail-on"]',
		) as HTMLButtonElement;
		expect(switchEl).not.toBeNull();
		await act(async () => {
			switchEl.click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({
			off: { "claude-code": true },
		});
	});
});

describe("parseArgs", () => {
	it("splits quoted arguments and refuses shell operators", () => {
		expect(parseArgs('--acp --name "my agent" $HOME')).toEqual([
			"--acp",
			"--name",
			"my agent",
			"$HOME",
		]);
		expect(parseArgs("--acp | tee x")).toBe(
			"Arguments can't hold shell operators.",
		);
		expect(parseArgs("")).toEqual([]);
	});
});

describe("parseArgs with Windows paths", () => {
	it.each([
		["--exe C:\\tools\\x.exe", ["--exe", "C:\\tools\\x.exe"]],
		['"C:\\Program Files\\x.exe" --a', ["C:\\Program Files\\x.exe", "--a"]],
		["\\\\host\\share\\x.exe", ["\\\\host\\share\\x.exe"]],
	])("keeps the backslashes of %s", (text, words) => {
		expect(parseArgs(text)).toEqual(words);
	});

	it("still refuses shell operators beside a Windows path", () => {
		expect(parseArgs("C:\\tools\\x.exe | tee y")).toBe(
			"Arguments can't hold shell operators.",
		);
	});
});

describe("AgentDetail: which agent runs next", () => {
	it("offers Use for new runs on a runnable agent that is not the setting, and sets the harness", async () => {
		mockHarnesses[2].runnable = true;
		mockHarnesses[2].installed = true;
		await act(async () => {
			root.render(<AgentDetail id="opencode" />);
		});
		const button = container.querySelector(
			'[data-testid="agent-detail-use-for-new-runs"]',
		) as HTMLButtonElement;
		expect(button.textContent).toBe("Use for new runs");
		expect(button.disabled).toBe(false);
		await act(async () => button.click());
		expect(mutateSpy).toHaveBeenCalledWith({ harness: "opencode" });
		mockHarnesses[2].runnable = false;
		mockHarnesses[2].installed = false;
	});

	it("reads In use, disabled, on the agent the setting names", async () => {
		mockHarnesses[0].runnable = true;
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const button = container.querySelector(
			'[data-testid="agent-detail-use-for-new-runs"]',
		) as HTMLButtonElement;
		expect(button.textContent).toBe("In use");
		expect(button.disabled).toBe(true);
	});

	it("names the providers an agent holds a login for as its account", async () => {
		mockHarnesses[2].checked = {
			outcome: "answers-acp",
			detail: "answers ACP",
			providers: ["Ollama Cloud", "Google"],
		} as HarnessStatus["checked"];
		await act(async () => {
			root.render(<AgentDetail id="opencode" />);
		});
		expect(
			container.querySelector('[data-testid="agent-detail-account"]')
				?.textContent,
		).toBe("Signed in to Ollama Cloud, Google");
		mockHarnesses[2].checked = null;
	});
});

describe("AgentDetail models: filter, favourites, names and labels (#1180)", () => {
	const listed = {
		source: "harness" as const,
		asOf: "",
		entries: [
			{ id: "opus", name: "Opus", status: null },
			{ id: "sonnet[1m]", name: "Sonnet", status: null },
		],
	};
	const rows = () =>
		Array.from(container.querySelectorAll('[data-testid^="agent-model-"]'))
			.map((el) => el.getAttribute("data-testid"))
			.filter((t) => /^agent-model-(?!add|star|show|fav|label)/.test(t ?? ""));

	it("Filter models narrows the rows by id; clearing it shows them all", async () => {
		mockHarnesses[0].models = listed;
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			expect(rows()).toEqual([
				"agent-model-gw-a",
				"agent-model-opus",
				"agent-model-sonnet[1m]",
			]);
			const filter = container.querySelector(
				'[data-testid="agent-models-filter"]',
			) as HTMLInputElement;
			expect(filter.placeholder).toBe("Filter models");
			const type = async (v: string) =>
				act(async () => {
					const set = Object.getOwnPropertyDescriptor(
						HTMLInputElement.prototype,
						"value",
					)?.set;
					set?.call(filter, v);
					filter.dispatchEvent(new Event("input", { bubbles: true }));
				});
			await type("SONNET");
			expect(rows()).toEqual(["agent-model-sonnet[1m]"]);
			await type("");
			expect(rows()).toHaveLength(3);
		} finally {
			mockHarnesses[0].models = { source: "harness", asOf: "", entries: [] };
		}
	});

	it("Favourite adds to the list apart from the star and keeps other agents' favourites", async () => {
		mockHarnesses[0].models = listed;
		mockSettings = {
			harness: "claude-code",
			favourites: [{ harness: "codex", model: "gpt-6" }],
		};
		mockChoice.models = { "claude-code": "sonnet[1m]" };
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			const fav = container.querySelector(
				'[aria-label="Favourite opus"]',
			) as HTMLButtonElement;
			expect(fav.getAttribute("aria-pressed")).toBe("false");
			await act(async () => fav.click());
			expect(mutateSpy).toHaveBeenCalledTimes(1);
			expect(mutateSpy).toHaveBeenLastCalledWith({
				favourites: [
					{ harness: "codex", model: "gpt-6" },
					{ harness: "claude-code", model: "opus" },
				],
			});
			// The star stays the default for this agent.
			expect(
				container
					.querySelector('[aria-label="Unstar sonnet[1m]"]')
					?.getAttribute("aria-pressed"),
			).toBe("true");
		} finally {
			mockHarnesses[0].models = { source: "harness", asOf: "", entries: [] };
		}
	});

	it("takes no favourite while the last change is still saving", async () => {
		mockHarnesses[0].models = listed;
		mockSaving = true;
		mutateSpy.mockClear();
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			const heart = container.querySelector(
				'[data-testid="agent-model-opus"] [data-testid="agent-model-favourite"]',
			) as HTMLButtonElement;
			expect(heart.getAttribute("aria-disabled")).toBe("true");
			await act(async () => heart.click());
			expect(mutateSpy).not.toHaveBeenCalled();
		} finally {
			mockSaving = false;
			mockHarnesses[0].models = { source: "harness", asOf: "", entries: [] };
		}
	});

	it("a custom model shows its own name and labels; a stored bare id still renders; a listed model shows none", async () => {
		mockHarnesses[0].models = listed;
		mockChoice.customModels = {
			"claude-code": [
				"gw-a",
				{ id: "gw-b", name: "Gateway B", labels: ["no-reasoning"] },
			],
		};
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			const row = (id: string) =>
				container.querySelector(`[data-testid="agent-model-${id}"]`);
			expect(row("gw-a")?.textContent).toContain("gw-a");
			expect(row("gw-b")?.textContent).toContain("Gateway B");
			expect(
				row("gw-b")?.querySelector(
					'[data-testid="agent-model-label-no-reasoning"]',
				)?.textContent,
			).toBe("No reasoning");
			expect(
				row("sonnet[1m]")?.querySelector(
					'[data-testid="agent-model-label-large-context"]',
				)?.textContent,
			).toBe("1M context");
			expect(
				row("opus")?.querySelector('[data-mark="modelCapability"]'),
			).toBeNull();
		} finally {
			mockHarnesses[0].models = { source: "harness", asOf: "", entries: [] };
		}
	});
});

describe("AgentDetail update, sign-out and change account (#1180)", () => {
	const reset = () => {
		const h = mockHarnesses[0];
		h.update = undefined;
		h.versionVsTested = undefined;
		h.newerRelease = undefined;
		h.signOut = undefined;
		h.switchAccount = undefined;
		h.checked = null;
		stageSpy.mockClear();
		checkHarnessSpy.mockClear();
	};
	const q = (id: string) =>
		container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

	it("Update stages the exact command in a fresh terminal, offers it to copy, and checks again when it ends", async () => {
		Object.assign(mockHarnesses[0], {
			update: { command: "claude update" },
			versionVsTested: "older",
		});
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			expect(q("update-claude-code-copy")?.textContent).toContain(
				"claude update",
			);
			await act(async () => q("update-claude-code")?.click());
			expect(stageSpy).toHaveBeenCalledTimes(1);
			const [line, opts] = stageSpy.mock.calls[0] as [
				string,
				{ fresh: boolean; onEnd: () => void },
			];
			expect(line).toBe("claude update; exit");
			expect(opts.fresh).toBe(true);
			await act(async () => opts.onEnd());
			expect(checkHarnessSpy).toHaveBeenCalledWith({ id: "claude-code" });
		} finally {
			reset();
		}
	});

	it("no Update button while the agent is current; a newer release shows it; a line is copy-only", async () => {
		Object.assign(mockHarnesses[0], {
			update: { command: "claude update" },
			versionVsTested: "same",
		});
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			expect(q("update-claude-code")).toBeNull();
			Object.assign(mockHarnesses[0], { newerRelease: "2.2.0" });
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			expect(q("update-claude-code")?.textContent).toBe("Update");
			Object.assign(mockHarnesses[0], {
				update: { line: "Download the latest release" },
			});
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			expect(q("update-claude-code")).toBeNull();
			expect(q("update-line-claude-code")?.textContent).toContain(
				"Download the latest release",
			);
		} finally {
			reset();
		}
	});

	it("Sign out and Change account stage their exact commands and check again when each ends", async () => {
		Object.assign(mockHarnesses[0], {
			checked: {
				outcome: "answers-acp",
				detail: "answers ACP",
				account: {
					label: "Max plan",
					email: "o@example.com",
					organization: null,
				},
			},
			signOut: { command: "claude auth logout" },
			switchAccount: { command: "claude auth login" },
		});
		try {
			await act(async () => root.render(<AgentDetail id="claude-code" />));
			await act(async () => q("sign-out-claude-code")?.click());
			await act(async () => q("change-account-claude-code")?.click());
			expect(stageSpy.mock.calls.map((c) => c[0])).toEqual([
				"claude auth logout; exit",
				"claude auth login; exit",
			]);
			const [signedOut, changed] = stageSpy.mock.calls.map(
				(c) => (c[1] as { onEnd: () => void }).onEnd,
			);
			await act(async () => signedOut?.());
			expect(checkHarnessSpy.mock.calls).toEqual([[{ id: "claude-code" }]]);
			checkHarnessSpy.mockClear();
			await act(async () => changed?.());
			expect(checkHarnessSpy.mock.calls).toEqual([[{ id: "claude-code" }]]);
		} finally {
			reset();
		}
	});

	it("Edit name and options writes the exact customModels patch, keeping other entries", async () => {
		mockChoice.customModels = { "claude-code": ["gw-a", "gw-z"] };
		await act(async () => root.render(<AgentDetail id="claude-code" />));
		await act(async () =>
			(
				container.querySelector(
					'[aria-label="Edit name and options of gw-a"]',
				) as HTMLButtonElement
			).click(),
		);
		const name = document.body.querySelector(
			'[data-testid="custom-model-name"]',
		) as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(name, "Gateway A");
			name.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () =>
			(
				document.body.querySelector(
					'[data-testid="custom-model-save"]',
				) as HTMLButtonElement
			).click(),
		);
		expect(mutateAsyncSpy).toHaveBeenLastCalledWith({
			customModels: {
				"claude-code": [{ id: "gw-a", name: "Gateway A" }, "gw-z"],
			},
		});
	});
});

describe("AgentDetail Clean profile (#1180 §3.4)", () => {
	afterEach(() => {
		delete mockHarnesses[0].cleanProfile;
	});

	it("where it holds, the switch writes cleanProfile for this agent", async () => {
		mockHarnesses[0].cleanProfile = { offered: true, on: false };
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		expect(
			container.querySelector('[data-testid="agent-clean-profile-row"]')
				?.textContent,
		).toBe("Clean profile");
		await act(async () => {
			(
				container.querySelector(
					'[data-testid="agent-clean-profile"]',
				) as HTMLButtonElement
			).click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({
			cleanProfile: { "claude-code": true },
		});
	});

	it("is read-only with the reason for a caller who cannot change what agents run", async () => {
		mockHarnesses[0].cleanProfile = { offered: true, on: false };
		mockSettings = { ...mockSettings, canEditRuntime: false };
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		const row = container.querySelector(
			'[data-testid="agent-clean-profile-row"]',
		);
		expect([
			(
				container.querySelector(
					'[data-testid="agent-clean-profile"]',
				) as HTMLButtonElement
			).disabled,
			row?.querySelector('[data-testid="host-only"]')?.textContent,
		]).toEqual([true, "Only the owner can change what an agent runs."]);
	});

	it("is absent where it is not offered", async () => {
		mockHarnesses[0].cleanProfile = {
			offered: false,
			on: false,
			reason: "Your Claude settings carry sign-in",
		};
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		expect(
			container.querySelector('[data-testid="agent-clean-profile"]'),
		).toBeNull();
	});
});

describe("AgentDetail isolated instances (#1398)", () => {
	const base: AgentInstance = {
		id: "work",
		harness: "claude-code",
		label: "Work",
		home: "/instances/work/home",
		localDefault: { permission: null },
		endpoint: null,
		createdAt: "2026-01-01T00:00:00Z",
		checked: null,
		signIn: {
			command: "CLAUDE_CONFIG_DIR=/instances/work/home claude auth login",
		},
		signOut: {
			command: "CLAUDE_CONFIG_DIR=/instances/work/home claude auth logout",
		},
	};
	const checked = (
		outcome: NonNullable<AgentInstance["checked"]>["outcome"],
	): NonNullable<AgentInstance["checked"]> => ({
		at: "2026-01-01T00:00:00Z",
		detail: "Instance check",
		outcome,
		version: null,
		companionVersion: null,
		servedModel: null,
		effort: null,
		modes: null,
		efforts: null,
		images: false,
		sandbox: null,
	});
	const query = (id: string, scope: ParentNode = container) =>
		scope.querySelector<HTMLElement>('[data-testid="' + id + '"]');
	const get = (id: string, scope?: ParentNode) => {
		const el = query(id, scope);
		if (!el) throw new Error("Missing test element: " + id);
		return el;
	};
	const draw = (id: HarnessId) =>
		act(async () => root.render(<AgentDetail id={id} />));

	it("shows Instances for installed Claude Code, Codex and OpenCode and hides it for uninstalled Codex", async () => {
		const statuses = mockHarnesses.map((harness) => harness.installed);
		try {
			await draw("claude-code");
			expect(
				container.querySelectorAll('[data-testid="agent-instances"]'),
			).toHaveLength(1);
			mockHarnesses[1].installed = false;
			await draw("codex");
			expect(query("agent-instances")).toBeNull();
			mockHarnesses[1].installed = true;
			await draw("codex");
			expect(
				container.querySelectorAll('[data-testid="agent-instances"]'),
			).toHaveLength(1);
			mockHarnesses[2].installed = true;
			await draw("opencode");
			expect(
				container.querySelectorAll('[data-testid="agent-instances"]'),
			).toHaveLength(1);
		} finally {
			mockHarnesses.forEach((harness, index) => {
				harness.installed = statuses[index];
			});
		}
	});

	it("renders the OpenCode instance note and version refusal with their exact text", async () => {
		const statuses = mockHarnesses.map((harness) => harness.installed);
		try {
			mockHarnesses[2].installed = true;
			mockInstances = [
				{
					...base,
					harness: "opencode",
					note: "Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: GROQ_API_KEY.",
					versionRefusal:
						"OpenCode 2.5.1 isolated instances need the tested 1.19 release.",
				},
			];
			await draw("opencode");
			const row = get("agent-instance-work");
			expect(query("agent-instance-note-work", row)?.textContent).toBe(
				"Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: GROQ_API_KEY.",
			);
			expect(query("agent-instance-version-work", row)?.textContent).toBe(
				"OpenCode 2.5.1 isolated instances need the tested 1.19 release.",
			);
		} finally {
			mockHarnesses.forEach((harness, index) => {
				harness.installed = statuses[index];
			});
		}
	});

	it("shows each Claude instance's own check state and only its applicable auth action", async () => {
		mockInstances = [
			{ ...base, id: "ready", checked: checked("answers-acp") },
			{ ...base, id: "signed-out", checked: checked("sign-in-needed") },
			{ ...base, id: "failed", checked: checked("failed-to-start") },
			base,
			{ ...base, id: "codex-work", harness: "codex" },
		];
		await draw("claude-code");

		const view = (id: string) => {
			const row = get("agent-instance-" + id);
			return [
				get("agent-instance-state-" + id, row).textContent,
				query("agent-instance-sign-in-" + id, row)?.textContent ?? null,
				query("agent-instance-sign-out-" + id, row)?.textContent ?? null,
			];
		};
		expect([
			view("ready"),
			view("signed-out"),
			view("failed"),
			view("work"),
		]).toEqual([
			["Ready", null, "Sign out"],
			["Sign-in needed", "Sign in", null],
			["Not responding", "Sign in", null],
			["Not checked yet", "Sign in", null],
		]);
		expect(query("agent-instance-codex-work")).toBeNull();
	});

	it("keeps Sign out when a signed-in instance is turned Off", async () => {
		const id = "cwork0123456789abcdefg";
		const instance = AgentInstanceSchema.parse({
			...base,
			id,
			checked: checked("answers-acp"),
			readiness: { state: "ready", ready: true, shared: false, missing: null },
		});
		mockInstances = [instance];
		await draw("claude-code");
		expect(get(`agent-instance-sign-out-${id}`).textContent).toBe("Sign out");
		mockInstances = [
			AgentInstanceSchema.parse({
				...instance,
				readiness: { ...instance.readiness, state: "off", ready: false },
			}),
		];
		await draw("claude-code");
		expect(get(`agent-instance-state-${id}`).textContent).toBe("Off");
		expect(query(`agent-instance-sign-out-${id}`)?.textContent).toBe(
			"Sign out",
		);
		expect(query(`agent-instance-sign-in-${id}`)).toBeNull();
	});

	it("shows an incompatible instance as Incompatible, not ready, though its last check answered ACP (#1486)", async () => {
		const readiness = {
			ready: false,
			shared: false,
			state: "incompatible",
			missing: null,
		} as const;
		const instance = AgentInstanceSchema.parse({
			...base,
			id: "cwork0123456789abcdefg",
			checked: checked("answers-acp"),
			readiness,
		});
		expect(instance.readiness).toEqual(readiness);
		expect(instanceState(instance)).toEqual({
			text: "Incompatible",
			tone: "danger",
		});

		mockInstances = [instance];
		await draw("claude-code");
		const row = get("agent-instance-" + instance.id);
		const state = get("agent-instance-state-" + instance.id, row);
		expect([
			state.textContent,
			state.getAttribute("data-tone"),
			query("agent-instance-sign-in-" + instance.id, row)?.textContent ?? null,
			query("agent-instance-sign-out-" + instance.id, row)?.textContent ?? null,
		]).toEqual(["Incompatible", "danger", "Sign in", null]);
	});

	it.each([
		{ action: "in", outcome: "sign-in-needed", verb: "login" },
		{ action: "out", outcome: "answers-acp", verb: "logout" },
	] as const)(
		"stages instance sign $action in a fresh terminal and checks that instance when the command ends",
		async ({ action, outcome, verb }) => {
			mockInstances = [{ ...base, checked: checked(outcome) }];
			stageSpy.mockClear();
			checkHarnessSpy.mockClear();
			await draw("claude-code");
			await act(async () =>
				get("agent-instance-sign-" + action + "-work").click(),
			);
			expect(stageSpy.mock.calls).toEqual([
				[
					"CLAUDE_CONFIG_DIR=/instances/work/home claude auth " +
						verb +
						"; exit",
					{ fresh: true, onEnd: expect.any(Function) },
				],
			]);
			expect(checkHarnessSpy.mock.calls).toEqual([]);
			const [, opts] = stageSpy.mock.calls[0] as [
				string,
				{ onEnd: () => void },
			];
			await act(async () => opts.onEnd());
			expect(checkHarnessSpy.mock.calls).toEqual([
				[{ id: "claude-code", agentInstance: "work" }],
			]);
		},
	);

	it("shows the exact inherited endpoint on an instance row and omits it for a null endpoint", async () => {
		mockInstances = [
			{
				...base,
				endpoint: {
					name: "ANTHROPIC_BASE_URL",
					url: "https://gateway.example/anthropic",
				},
			},
			{ ...base, id: "personal", label: "Personal" },
		];
		await draw("claude-code");

		expect
			.soft(
				query("agent-instance-endpoint-work", get("agent-instance-work"))
					?.textContent,
			)
			.toBe(
				"Requests go to https://gateway.example/anthropic (ANTHROPIC_BASE_URL from your environment)",
			);
		expect(
			query("agent-instance-endpoint-personal", get("agent-instance-personal")),
		).toBeNull();
	});

	it("shows the selected instance check error and clears it after a successful retry", async () => {
		vi.stubGlobal("reportError", vi.fn());
		try {
			checkInstanceSpy.mockRejectedValueOnce(new Error("boom"));
			mockInstances = [base];
			await draw("claude-code");
			const row = get("agent-instance-work");
			const check = get("agent-instance-check-work", row);
			await act(async () => check.click());
			await vi.waitFor(() => {
				expect(query("agent-instance-check-error-work", row)?.textContent).toBe(
					"Check failed: boom. Try Check again.",
				);
			});
			await act(async () => check.click());
			await vi.waitFor(() => {
				expect(query("agent-instance-check-error-work", row)).toBeNull();
			});
			expect(checkInstanceSpy.mock.calls).toEqual([
				[{ id: "claude-code", agentInstance: "work" }],
				[{ id: "claude-code", agentInstance: "work" }],
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("keeps a successfully checked instance Ready and shows the later timeout detail and time", async () => {
		const at = "2026-01-02T00:00:00Z";
		const realToLocaleString = Date.prototype.toLocaleString;
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-02T01:00:00Z"));
		const locale = vi
			.spyOn(Date.prototype, "toLocaleString")
			.mockImplementation(function (this: Date) {
				return realToLocaleString.call(this, "en-US", { timeZone: "UTC" });
			});
		try {
			mockInstances = [
				{
					...base,
					checked: {
						...checked("answers-acp"),
						lastTry: {
							detail: "timed out after 30s",
							outcome: "no-answer",
							at,
						},
					},
				},
			];
			await draw("claude-code");
			const row = get("agent-instance-work");
			const timeout = get("agent-instance-last-try-work", row);
			expect(query("agent-instance-state-work", row)?.textContent).toBe(
				"Ready",
			);
			expect(timeout.firstChild?.textContent).toBe("Last check timed out");
			expect(timeout.querySelector("span")?.textContent).toBe(
				"timed out after 30s · 1/2/2026, 12:00:00 AM",
			);
		} finally {
			locale.mockRestore();
			vi.useRealTimers();
		}
	});

	it("adds an instance with a trimmed label, disables the name while pending and clears it after success", async () => {
		const created = Promise.withResolvers<Record<string, never>>();
		createInstanceSpy.mockReturnValueOnce(created.promise);
		await draw("claude-code");

		const input = get("agent-instance-label") as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, "  Work account  ");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			get("agent-instance-create").click();
		});
		expect(createInstanceSpy.mock.calls).toEqual([
			[{ harness: "claude-code", label: "Work account" }],
		]);
		expect(input.value).toBe("  Work account  ");
		expect.soft(input.disabled).toBe(true);
		await act(async () => created.resolve({}));
		expect([input.value, input.disabled]).toEqual(["", false]);
	});
});

describe("AgentDetail incompatible ACP protocol (#1489)", () => {
	const original = mockHarnesses.map((h) => ({ ...h }));
	afterEach(() => {
		for (const [i, h] of mockHarnesses.entries()) Object.assign(h, original[i]);
	});

	const failed = (
		detail: string,
		version: string | null,
		companionVersion: string | null = null,
		outcome: "failed-to-start" | "no-answer" = "failed-to-start",
	): HarnessStatus["checked"] => ({
		at: "2026-11-20T10:00:00.000Z",
		outcome,
		detail,
		version,
		companionVersion,
		servedModel: null,
		effort: null,
		modes: null,
		efforts: null,
		images: false,
		sandbox: null,
	});
	const text = (id: string) =>
		container.querySelector(`[data-testid="${id}"]`)?.textContent;
	const show = async (
		id: "claude-code" | "codex" | "opencode",
		checked: HarnessStatus["checked"],
		tested: HarnessStatus["tested"],
	) => {
		const harness = mockHarnesses.find((h) => h.id === id) as HarnessStatus;
		Object.assign(harness, { installed: true, checked, tested });
		await act(async () => root.render(<AgentDetail id={id} />));
	};
	const expectIncompatible = (raw: string, sentence: string) => {
		expect.soft(text("agent-detail-state")).toBe("Incompatible");
		expect.soft(text("agent-detail-check-line")).toBe(sentence);
		const line = container.querySelector(
			'[data-testid="agent-detail-check-line"]',
		) as HTMLElement;
		const beneath = Array.from(container.querySelectorAll("*")).filter(
			(el) =>
				el.textContent === raw &&
				!line.contains(el) &&
				line.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
		);
		expect.soft(beneath.length).toBe(1);
		expect(text("agent-detail-check")).toBe("Check");
	};

	const adapterTested = {
		version: "0.8.0",
		date: "2026-11-01",
		companion: "4.0.0",
	};
	it.each([
		{
			id: "claude-code" as const,
			n: 2,
			companion: "4.5.6",
			sentence:
				"Claude Code's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			id: "claude-code" as const,
			n: 0,
			companion: null,
			sentence:
				"Claude Code's ACP adapter 0.9.0 uses protocol 0; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			id: "codex" as const,
			n: 2,
			companion: "4.5.6",
			sentence:
				"Codex's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			id: "codex" as const,
			n: 0,
			companion: null,
			sentence:
				"Codex's ACP adapter 0.9.0 uses protocol 0; this PrismaLens supports 1. Update PrismaLens.",
		},
	])(
		"$id's bundled adapter on protocol $n (CLI $companion) names the adapter and its version",
		async ({ id, n, companion, sentence }) => {
			const raw = `Unsupported ACP protocol version ${n}; expected 1`;
			await show(
				id,
				failed(`failed to start: ${raw}`, "0.9.0", companion),
				adapterTested,
			);
			expectIncompatible(raw, sentence);
		},
	);

	it.each([
		{
			n: 2,
			sentence:
				"OpenCode 3.0.0 uses ACP protocol 2; this PrismaLens supports 1. Update PrismaLens, or install the OpenCode version it was tested with (2.1.0).",
		},
		{
			n: 0,
			sentence:
				"OpenCode 3.0.0 uses ACP protocol 0; this PrismaLens supports 1. Update OpenCode.",
		},
	])(
		"native OpenCode on protocol $n says which side to update",
		async ({ n, sentence }) => {
			const raw = `Unsupported ACP protocol version ${n}; expected 1`;
			await show("opencode", failed(`failed to start: ${raw}`, "3.0.0"), {
				version: "2.1.0",
				date: "2026-11-01",
			});
			expectIncompatible(raw, sentence);
		},
	);

	const malformed = "Missing or malformed ACP protocol version; expected 1";
	it.each(
		(
			[
				["claude-code", "Claude Code"],
				["codex", "Codex"],
				["opencode", "OpenCode"],
			] as const
		).flatMap(([id, label]) =>
			["", "failed to start: "].map((prefix) => ({ id, label, prefix })),
		),
	)(
		"$id's malformed version (prefix '$prefix') reads Incompatible",
		async ({ id, label, prefix }) => {
			await show(id, failed(`${prefix}${malformed}`, "3.0.0"), adapterTested);
			expectIncompatible(
				malformed,
				`${label} returned no valid ACP protocol version; this PrismaLens supports 1. Update PrismaLens.`,
			);
		},
	);

	it.each([
		{
			id: "claude-code" as const,
			path: "/opt/adapters/claude-agent-acp",
			version: "0.9.0",
			n: 2,
			sentence:
				"Claude Code's ACP adapter at /opt/adapters/claude-agent-acp (0.9.0) uses protocol 2; this PrismaLens supports 1. Update or remove that adapter to use the one PrismaLens ships.",
		},
		{
			id: "codex" as const,
			path: "/opt/adapters/codex-acp",
			version: null,
			n: 0,
			sentence:
				"Codex's ACP adapter at /opt/adapters/codex-acp uses protocol 0; this PrismaLens supports 1. Update or remove that adapter to use the one PrismaLens ships.",
		},
	])(
		"$id's adapter from PATH (version $version) is named by path, to update or remove",
		async ({ id, path, version, n, sentence }) => {
			const raw = `Unsupported ACP protocol version ${n}; expected 1`;
			const checked = failed(`failed to start: ${raw}`, version);
			await show(
				id,
				checked && { ...checked, adapterPath: path },
				adapterTested,
			);
			expectIncompatible(raw, sentence);
		},
	);

	it("a check that got no answer still reads Not responding, with its own detail", async () => {
		await show(
			"claude-code",
			failed("initialize: no answer in 30s", "3.0.0", null, "no-answer"),
			null,
		);
		expect(text("agent-detail-state")).toBe("Not responding");
		expect(text("agent-detail-check-line")).toBe(
			"initialize: no answer in 30s",
		);
	});

	it("another failed start keeps Not responding and its own detail", async () => {
		await show(
			"claude-code",
			failed("failed to start: spawn claude ENOENT", "0.9.0"),
			null,
		);
		expect(text("agent-detail-state")).toBe("Not responding");
		expect(text("agent-detail-check-line")).toBe(
			"failed to start: spawn claude ENOENT",
		);
	});
});

describe("AgentDetail shared sign-in (#1486)", () => {
	const line =
		"Shared with your Claude Code sign-in on this computer. Signing out here signs it out there too.";
	const claude = mockHarnesses[0] as HarnessStatus;

	afterEach(() => {
		delete claude.readiness;
	});

	it("shows the shared line only when readiness.shared is true", async () => {
		claude.readiness = {
			ready: true,
			shared: true,
			state: "ready",
			missing: null,
		};
		await act(async () => {
			root.render(<AgentDetail id="claude-code" />);
		});
		expect(container.textContent).toContain(line);

		claude.readiness = {
			ready: true,
			shared: false,
			state: "ready",
			missing: null,
		};
		await act(async () => {
			root.render(<AgentDetail key="own" id="claude-code" />);
		});
		expect(container.textContent).not.toContain("Shared with your");
	});
});

describe("AgentDetail runtime line and rating", () => {
	const opencode = mockHarnesses[2] as HarnessStatus;
	const original = { ...opencode };
	afterEach(() => {
		Object.assign(opencode, original);
		delete opencode.readiness;
	});

	const show = async (
		readiness: Partial<NonNullable<HarnessStatus["readiness"]>>,
	) => {
		opencode.installed = true;
		opencode.readiness = {
			ready: true,
			shared: false,
			state: "ready",
			missing: null,
			...readiness,
		};
		await act(async () => root.render(<AgentDetail id="opencode" />));
	};
	const binary = (source: "managed" | "own") => ({
		source,
		version: "2.5.1",
		path: "C:/tools/opencode.exe",
	});

	it("names the PrismaLens copy and a broken rating's note", async () => {
		await show({
			binary: binary("managed"),
			adapter: null,
			rating: {
				rating: "broken",
				component: "opencode",
				version: "2.5.1",
				note: "cancel never returns",
			},
		});
		expect(container.textContent).toContain("PrismaLens copy 2.5.1");
		expect(container.textContent).toContain(
			"OpenCode 2.5.1 doesn't work with PrismaLens: cancel never returns.",
		);
	});

	it("says why OpenCode 2.x cannot run and what works", async () => {
		await show({
			binary: { ...binary("own"), version: "2.6.6" },
			adapter: null,
			rating: {
				rating: "broken",
				fixed: true,
				component: "opencode",
				version: "2.6.6",
				note: "it can't hold your permission level yet. Use OpenCode 1.19, or PrismaLens's copy in Settings → Agents → OpenCode",
			},
		});
		expect(container.textContent).toContain(
			"OpenCode 2.6.6 doesn't work with PrismaLens: it can't hold your permission level yet. Use OpenCode 1.19, or PrismaLens's copy in Settings → Agents → OpenCode.",
		);
	});

	it("shows a graceful rating as limited support", async () => {
		await show({
			binary: binary("managed"),
			adapter: null,
			rating: {
				rating: "graceful",
				component: "opencode",
				version: "2.5.1",
				note: "cancel never returns",
			},
		});
		expect(container.textContent).toContain(
			"OpenCode 2.5.1 has limited support in PrismaLens: cancel never returns.",
		);
	});

	it("shows the user's own install with its path", async () => {
		await show({ binary: binary("own"), adapter: null });
		expect(container.textContent).toContain(
			"Your install 2.5.1 · C:/tools/opencode.exe",
		);
	});

	it("says the managed copy is missing when it fell back", async () => {
		await show({
			binary: binary("own"),
			adapter: null,
			fellBack: "managed-missing",
		});
		expect(container.textContent?.replace(/’/g, "'")).toContain(
			"PrismaLens's copy is missing or damaged; running your install.",
		);
	});
});

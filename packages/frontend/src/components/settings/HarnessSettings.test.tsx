// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel, HarnessId } from "@prismalens/config/harness";
import type { HarnessStatus } from "@prismalens/contracts";
import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessSettings, testedHint, versionText } from "./HarnessSettings";
import { PermissionsSettings } from "./PermissionsSettings";

const mutateSpy = vi.fn();
const mockSelection: { harness: string | null } = { harness: "claude-code" };
const mockSettings: Record<string, unknown> = { harness: "claude-code" };
const mutateAsyncSpy = vi.fn();
let mockCheckError: Error | null = null;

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
		installed: true,
		runnable: true,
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

const { stageSpy, checkHarnessSpy } = vi.hoisted(() => ({
	stageSpy: vi.fn(),
	checkHarnessSpy: vi.fn(async () => ({})),
}));

const managed = vi.hoisted(() => ({
	jobs: [] as unknown[],
	rows: [] as unknown[],
	failed: false,
	refetch: vi.fn(),
}));
vi.mock("@/lib/api/hooks/use-managed-agents", () => ({
	useManagedJobs: () => managed.jobs,
	useAgentUpdates: () =>
		managed.failed
			? { isError: true, refetch: managed.refetch }
			: { data: { rows: managed.rows } },
}));

// Its rows have their own tests.
// Each section has its own tests; this page's tests read only the page (#1180).
vi.mock("./SharedSetOffer", () => ({ SharedSetOffer: () => null }));
vi.mock("./SharedSetSettings", () => ({ SharedSetSettings: () => null }));
vi.mock("./AgentThreadsSettings", () => ({
	AgentThreadsGroup: () => null,
	ThreadCapRows: () => null,
}));
vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: mockHarnesses,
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
		isPending: false,
		error: null,
	}),
	useCheckAllHarnesses: () => ({
		mutate: vi.fn(),
		isPending: false,
		isSuccess: false,
	}),
	useCheckHarness: () => ({
		mutate: vi.fn(),
		mutateAsync: vi.fn(),
		isPending: false,
		error: mockCheckError,
	}),
}));

// Permissions reads what each agent enforced; these tests have no runs.
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: { rows: [] } }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	client: { settings: { harnesses: { checkHarness: checkHarnessSpy } } },
}));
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
	harnesses: mockHarnesses,
	effective: mockHarnesses[0],
	model: "",
	efforts: {} as Record<string, string | null>,
	axes: {
		accessLevels: {},
	} as {
		accessLevels: Partial<Record<HarnessId, AccessLevel>>;
		unread?: boolean;
	},
	setting: "claude-code",
	customModels: { "claude-code": ["gw-a"] } as Record<string, string[]>,
	isLoading: false,
	isError: false,
};

vi.mock("@/components/agent/AgentPicker", async () => ({
	useAgentChoice: () => mockChoice,
	AgentModelPicker: () => <div data-testid="stub-agent-model-picker" />,
	EffortChip: () => <div data-testid="stub-effort-chip" />,
	defaultAccessOf: (
		await vi.importActual<typeof import("@/components/agent/agent-choice")>(
			"@/components/agent/agent-choice",
		)
	).defaultAccessOf,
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
	root = createRoot(container);
	mutateSpy.mockClear();
	mutateAsyncSpy.mockClear();
	mutateAsyncSpy.mockResolvedValue(undefined);
	mockHarnesses[0].localDefault = { permission: null };
	mockChoice = {
		harnesses: mockHarnesses,
		effective: mockHarnesses[0],
		model: "",
		efforts: {},
		axes: {
			accessLevels: {},
		},
		setting: "claude-code",
		customModels: { "claude-code": ["gw-a"] },
		isLoading: false,
		isError: false,
	};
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

describe("one treatment for every thread, whoever starts it", () => {
	it.each([
		["Permissions", () => <PermissionsSettings />],
		["Agent", () => <HarnessSettings />],
	])("%s offers no setting for scheduled threads only", async (_page, view) => {
		await act(async () => {
			root.render(view());
		});
		expect(container.innerHTML).not.toMatch(/unattended/i);
	});
});

describe("HarnessSettings strict mode (#817)", () => {
	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("is off by default and turning it on saves strictEnv", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		const row = container.querySelector(
			'[data-testid="harness-strict-env-row"]',
		);
		expect(row?.textContent).toContain("Only pass named variables");
		// 729edb0d1: a setting's sentence is its label's hint, not a ? button.
		expect(
			Array.from(
				row?.querySelectorAll('[data-testid="setting-about"]') ?? [],
				(e) => e.getAttribute("aria-description"),
			).join("\n"),
		).toContain("minus PrismaLens's own secrets");
		const toggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="harness-strict-env"]',
		);
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		await act(async () => {
			toggle?.click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({ strictEnv: true });
	});

	it("is read-only on a paired device", async () => {
		mockSettings.canEditRuntime = false;
		mockSettings.strictEnv = true;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			const toggle = container.querySelector<HTMLButtonElement>(
				'[data-testid="harness-strict-env"]',
			);
			expect(toggle?.getAttribute("aria-checked")).toBe("true");
			expect(toggle?.disabled).toBe(true);
		} finally {
			delete mockSettings.canEditRuntime;
			delete mockSettings.strictEnv;
		}
	});
});

describe("HarnessSettings resume after a restart (#981)", () => {
	const row = () =>
		container.querySelector('[data-testid="harness-resume-after-restart-row"]');
	const toggle = () =>
		container.querySelector<HTMLButtonElement>(
			'[data-testid="harness-resume-after-restart"]',
		);

	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("is on when the setting is absent, says what it does, and turning it off saves false", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		expect(row()?.textContent).toContain("Resume after a restart");
		// 729edb0d1: a setting's sentence is its label's hint, not a ? button.
		expect(
			Array.from(
				row()?.querySelectorAll('[data-testid="setting-about"]') ?? [],
				(e) => e.getAttribute("aria-description"),
			).join("\n"),
		).toContain(
			"Runs a restart cut off carry on when PrismaLens starts again within a day.",
		);
		expect(toggle()?.getAttribute("aria-checked")).toBe("true");
		expect(toggle()?.disabled).toBe(false);
		await act(async () => {
			toggle()?.click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({ resumeAfterRestart: false });
	});

	it("the label toggles it", async () => {
		mockSettings.resumeAfterRestart = false;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(toggle()?.getAttribute("aria-checked")).toBe("false");
			const label = row()?.querySelector("label");
			expect(label?.getAttribute("for")).toBe("harness-resume-after-restart");
			expect(toggle()?.id).toBe("harness-resume-after-restart");
		} finally {
			delete mockSettings.resumeAfterRestart;
		}
	});

	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("is read-only on a paired device, and says who can change it", async () => {
		mockSettings.canEditRuntime = false;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(toggle()?.disabled).toBe(true);
			// 729edb0d1: a setting's sentence is its label's hint, not a ? button.
			expect(
				Array.from(
					row()?.querySelectorAll('[data-testid="setting-about"]') ?? [],
					(e) => e.getAttribute("aria-description"),
				).join("\n"),
			).toContain("Only the computer running PrismaLens can change this.");
			expect(document.body.textContent).not.toContain("carry on if it was off");
		} finally {
			delete mockSettings.canEditRuntime;
		}
	});
});

describe("HarnessSettings agents list (#907)", () => {
	it("lists only agents that can run, each with a chevron to its page", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		expect(
			container.querySelector('[data-testid="harness-row-claude-code"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="harness-row-codex"]'),
		).toBeNull();
		expect(container.textContent).not.toContain("not installed");
		const link = container.querySelector(
			'[data-testid="harness-open-claude-code"]',
		);
		expect(link?.getAttribute("href")).toBe(
			"/settings?tab=agent&agent=claude-code",
		);
		expect(
			container.querySelector('[data-testid="harness-custom-models"]'),
		).toBeNull();
	});

	it("shows a failed Check on the agent's row", async () => {
		mockCheckError = new Error("The API is unavailable");
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			const row = container.querySelector(
				'[data-testid="harness-row-claude-code"]',
			);
			expect(row?.querySelector('[role="alert"]')?.textContent).toContain(
				"The API is unavailable",
			);
		} finally {
			mockCheckError = null;
		}
	});

	it("shows the one warning when no agent can run", async () => {
		const saved = mockHarnesses.map((h) => h.runnable);
		for (const h of mockHarnesses) h.runnable = false;
		mockSelection.harness = null;
		mockSettings.harness = "auto";
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(
				container.querySelector('[data-testid="harness-none-available"]')
					?.textContent,
			).toBe("No agent can run.");
			// Installed agents stay listed with their state (#1171).
			expect(
				container.querySelector('[data-testid^="harness-row-"]'),
			).not.toBeNull();
		} finally {
			mockHarnesses.forEach((h, i) => {
				h.runnable = saved[i] ?? false;
			});
			mockSelection.harness = "claude-code";
			mockSettings.harness = "claude-code";
		}
	});

	it("keeps the saved agent listed when it can't run", async () => {
		const saved = mockHarnesses[0].runnable;
		mockHarnesses[0].runnable = false;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(
				container.querySelector('[data-testid="harness-row-claude-code"]'),
			).not.toBeNull();
		} finally {
			mockHarnesses[0].runnable = saved;
		}
	});
});

describe("HarnessSettings agent rows (#911)", () => {
	it("gives each row one state word and at most one note; the detail lives on the agent page", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		const row = (id: string) =>
			container.querySelector(`[data-testid="harness-row-${id}"]`);
		expect(
			row("claude-code")?.querySelector(
				'[data-testid="harness-check-result-claude-code"]',
			)?.textContent,
		).toBe("Not checked yet");
		expect(
			row("claude-code")?.querySelector(
				'[data-testid="harness-note-claude-code"]',
			)?.textContent,
		).toBe("Used by the next run");
		expect(
			row("opencode")?.querySelector('[data-testid^="harness-note-"]'),
		).toBeNull();
		expect(
			row("opencode")?.querySelector('[data-testid="harness-opencode-asks"]'),
		).toBeNull();
		expect(row("opencode")?.textContent).not.toContain("Images");
	});
});

describe("HarnessSettings signed-out row (w8-9)", () => {
	it("names the agent's own login command and the Check button when the last check needs a sign-in", async () => {
		const saved = mockHarnesses[0].checked;
		const savedHint = mockHarnesses[0].loginHint;
		mockHarnesses[0].loginHint =
			"`claude auth login`, or `ANTHROPIC_API_KEY` in env";
		mockHarnesses[0].checked = {
			at: "",
			outcome: "sign-in-needed",
			detail: "sign in needed",
			version: null,
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
		};
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(
				container.querySelector(
					'[data-testid="harness-check-result-claude-code"]',
				)?.textContent,
			).toBe("Sign-in needed");
			expect(
				container.querySelector('[data-testid="harness-note-claude-code"]')
					?.textContent,
			).toBe("Run claude auth login in a terminal, then Check.");
			expect(
				container.querySelector('[data-testid="sign-in-copy-claude-code"] code')
					?.textContent,
			).toBe("claude auth login");
		} finally {
			mockHarnesses[0].checked = saved;
			mockHarnesses[0].loginHint = savedHint;
		}
	});
});

describe("Permissions → Default per agent (#673 w21, #1101 cat 18)", () => {
	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("lists a level select for each agent that can run, with PrismaLens's pick and the agent's note", async () => {
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		const row = container.querySelector(
			'[data-testid="permissions-agent-claude-code"]',
		);
		expect(row?.textContent).toContain("Full access, PrismaLens's pick.");
		expect(row?.textContent).toContain(
			"Your ~/.claude/settings.json allow and deny rules",
		);
		expect(
			container.querySelector(
				'[data-testid="permissions-agent-claude-code-select"]',
			),
		).not.toBeNull();
		expect(
			container.querySelector(
				'[data-testid="permissions-agent-opencode-select"]',
			),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="permissions-agent-codex"]'),
		).toBeNull();
	});

	it("never cuts off the Full access risk, on the level's own row or on an agent's", async () => {
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		const risks = [
			"permissions-level-full-access",
			"permissions-agent-claude-code",
			"permissions-agent-opencode",
		].map((id) => {
			const risk = container.querySelector(`[data-testid="${id}"] .text-warn`);
			return [risk?.textContent, !!risk?.closest(".line-clamp-2")];
		});
		const whole = [
			"Risk: nothing asks first; the agent can delete files, push and run any command as you.",
			false,
		];
		expect(risks).toEqual([whole, whole, whole]);
	});

	it("reads Auto, set here, and resets at once to the level the agent's own file names", async () => {
		mockHarnesses[0].localDefault = {
			permission: {
				level: "auto-edits",
				file: "~/.claude/settings.json",
				value: "acceptEdits",
			},
		};
		mockChoice = {
			...mockChoice,
			axes: {
				accessLevels: { "claude-code": "auto" },
			},
		};
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		const row = container.querySelector(
			'[data-testid="permissions-agent-claude-code"]',
		);
		expect(row?.textContent).toContain("Auto, set here.");
		const reset = container.querySelector<HTMLButtonElement>(
			'[data-testid="permissions-agent-claude-code-reset"]',
		);
		expect(reset?.textContent).toBe("Reset");
		await act(async () => {
			reset?.click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({
			accessLevels: { "claude-code": null },
		});
	});
});

describe("Permissions → Default per agent, Reset", () => {
	const at = <T extends Element = HTMLElement>(id: string) =>
		document.querySelector<T>(`[data-testid="${id}"]`);
	const resetFrom = async (set: AccessLevel) => {
		mockChoice = {
			...mockChoice,
			axes: { accessLevels: { "claude-code": set } },
		};
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		await act(async () => {
			at("permissions-agent-claude-code-reset")?.click();
		});
	};
	const cleared = { accessLevels: { "claude-code": null } };

	it("asks before a Reset that gives the agent Full access, and saves only once confirmed", async () => {
		await resetFrom("supervised");
		expect(at("permissions-full-access-confirm")?.textContent).toContain(
			"Give Claude Code full access?",
		);
		expect([mutateSpy.mock.calls, mutateAsyncSpy.mock.calls]).toEqual([[], []]);
		await act(async () => {
			at("permissions-full-access-confirm-ok")?.click();
		});
		expect([mutateSpy.mock.calls, mutateAsyncSpy.mock.calls]).toEqual([
			[],
			[[cleared]],
		]);
	});

	it("resets at once from Full access, which gives nothing more", async () => {
		await resetFrom("full-access");
		expect(at("permissions-full-access-confirm")).toBeNull();
		expect(mutateSpy.mock.calls).toEqual([[cleared]]);
	});

	it("shows one level on the row while Settings is not read", async () => {
		mockChoice = {
			...mockChoice,
			axes: { accessLevels: {}, unread: true },
		};
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		expect([
			at("permissions-agent-claude-code")?.textContent?.includes(
				"Ask always, until PrismaLens can read your settings.",
			),
			at("permissions-agent-claude-code-select")?.textContent,
		]).toEqual([true, "Ask always"]);
	});
});

describe("Permissions → Default per agent, the level in force", () => {
	const rowText = (id: string) =>
		container.querySelector(`[data-testid="permissions-agent-${id}"]`)
			?.textContent;

	it("names the narrower level a stored level runs as when the agent's check lacks its mode", async () => {
		const claude = mockHarnesses[0];
		const saved = claude.checked;
		claude.checked = {
			at: "",
			outcome: "answers-acp",
			detail: "",
			version: null,
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: [{ id: "default", name: "Manual" }],
			efforts: [],
			images: true,
			sandbox: null,
		} as unknown as HarnessStatus["checked"];
		mockChoice = {
			...mockChoice,
			axes: { accessLevels: { "claude-code": "full-access" } },
		};
		try {
			await act(async () => {
				root.render(<PermissionsSettings />);
			});
			expect(
				container.querySelector('[data-testid="permissions-held-claude-code"]')
					?.textContent,
			).toBe(
				"Claude Code doesn't offer Full access here, so it runs at Ask always.",
			);
		} finally {
			claude.checked = saved;
		}
	});

	it("says a stored level held only by answering the agent's asks applies when it asks", async () => {
		mockChoice = {
			...mockChoice,
			axes: { accessLevels: { opencode: "auto" } },
		};
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		expect(rowText("opencode")).toContain("Auto applies when this agent asks.");
		expect(rowText("claude-code")).not.toContain(
			"applies when this agent asks",
		);
	});
});

describe("versionText", () => {
	it("returns '1.18.32, tested with 1.18.30' when checked.version differs from tested.version", () => {
		const h = {
			...mockHarnesses[0],
			checked: {
				at: "",
				outcome: "answers-acp" as const,
				detail: "",
				version: "1.18.32",
				companionVersion: null,
				servedModel: null,
				effort: null,
				modes: [],
				efforts: [],
				images: false,
				sandbox: null,
			},
			tested: { version: "1.18.30", date: "2026-10-01" },
		};
		expect(versionText(h)).toBe("1.18.32, tested with 1.18.30");
	});

	it("returns '1.18.30, tested with 1.18.30' when equal (#831 w6-4)", () => {
		const h = {
			...mockHarnesses[0],
			checked: {
				at: "",
				outcome: "answers-acp" as const,
				detail: "",
				version: "1.18.30",
				companionVersion: null,
				servedModel: null,
				effort: null,
				modes: [],
				efforts: [],
				images: false,
				sandbox: null,
			},
			tested: { version: "1.18.30", date: "2026-10-01" },
		};
		expect(versionText(h)).toBe("1.18.30, tested with 1.18.30");
	});

	it("returns 'tested with 1.18.30' with no check", () => {
		const h = {
			...mockHarnesses[0],
			checked: null,
			tested: { version: "1.18.30", date: "2026-10-01" },
		};
		expect(versionText(h)).toBe("tested with 1.18.30");
	});

	it("returns '2.1.296, tested with 2.1.296' when checked.companionVersion is 2.1.296 and tested.companion is 2.1.296", () => {
		const h = {
			...mockHarnesses[0],
			checked: {
				at: "",
				outcome: "answers-acp" as const,
				detail: "",
				version: "0.81.1",
				companionVersion: "2.1.296",
				servedModel: null,
				effort: null,
				modes: [],
				efforts: [],
				images: false,
				sandbox: null,
			},
			tested: { version: "0.81.1", date: "2026-10-11", companion: "2.1.296" },
		};
		expect(versionText(h)).toBe("2.1.296, tested with 2.1.296");
	});

	it("names the adapter's tested version when no CLI version was tested (#831 w6-3)", () => {
		const h = {
			...mockHarnesses[0],
			label: "Codex",
			checked: {
				at: "",
				outcome: "answers-acp" as const,
				detail: "",
				version: "1.13.1",
				companionVersion: "0.162.1",
				servedModel: null,
				effort: null,
				modes: [],
				efforts: [],
				images: false,
				sandbox: null,
			},
			tested: { version: "1.13.1", date: "2026-09-24" },
		};
		expect(versionText(h)).toBe("0.162.1, adapter tested with 1.13.1");
		expect(testedHint(h)).toBe("PrismaLens was tested with its adapter 1.13.1");
		expect(
			testedHint({
				...h,
				label: "Claude Code",
				tested: { version: "0.81.1", date: "2026-10-11", companion: "2.1.296" },
			}),
		).toBe(
			"PrismaLens was tested with Claude Code 2.1.296 through its adapter 0.81.1",
		);
	});

	it("keeps the adapter wording when the check needed a sign-in (w8-8)", () => {
		const h = {
			...mockHarnesses[0],
			label: "Codex",
			checked: {
				at: "",
				outcome: "sign-in-needed" as const,
				detail: "sign in needed (API Key, ChatGPT)",
				version: null,
				companionVersion: "0.162.1",
				servedModel: null,
				effort: null,
				modes: null,
				efforts: null,
				images: false,
				sandbox: null,
			},
			tested: { version: "1.13.1", date: "2026-09-24" },
		};
		expect(versionText(h)).toBe("0.162.1, adapter tested with 1.13.1");
	});

	it("names the tested CLI, not the adapter, before any check (w8-8)", () => {
		const h = {
			...mockHarnesses[0],
			checked: null,
			tested: { version: "0.81.1", date: "2026-10-11", companion: "2.1.296" },
		};
		expect(versionText(h)).toBe("tested with 2.1.296");
	});

	it("returns null with neither", () => {
		const h = {
			...mockHarnesses[0],
			checked: null,
			tested: null,
		};
		expect(versionText(h)).toBeNull();
	});
});

describe("HarnessSettings walked-away install", () => {
	const FAILED = "1.2.3 failed. Download unavailable.";
	const codexRow = () =>
		container.querySelector('[data-testid="harness-row-codex"]');
	afterEach(() => {
		managed.jobs = [];
	});

	it("shows no install result without a job", async () => {
		await act(async () => root.render(<HarnessSettings />));
		expect(
			container.querySelectorAll('[data-testid="agent-install-status"]'),
		).toHaveLength(0);
	});

	it("shows the failure on the missing agent's own row", async () => {
		managed.jobs = [
			{
				agent: "codex",
				id: "run",
				version: "1.2.3",
				phase: "finished",
				outcome: { result: "failed", reason: "Download unavailable." },
			},
		];
		await act(async () => root.render(<HarnessSettings />));
		expect(
			codexRow()?.querySelector('[data-testid="agent-install-status"]')
				?.textContent,
		).toBe(FAILED);
	});
});

describe("HarnessSettings Update all (#1180)", () => {
	afterEach(() => {
		for (const h of mockHarnesses) {
			h.update = undefined;
			h.versionVsTested = undefined;
			h.newerRelease = undefined;
		}
		stageSpy.mockClear();
		checkHarnessSpy.mockClear();
	});

	it("joins two due update commands with `; ` in one fresh terminal and checks both again", async () => {
		Object.assign(mockHarnesses[0], {
			update: { command: "claude update" },
			versionVsTested: "older",
		});
		Object.assign(mockHarnesses[2], {
			update: { command: "opencode upgrade" },
			newerRelease: "2.5.0",
		});
		await act(async () => root.render(<HarnessSettings />));
		await act(async () =>
			(
				container.querySelector(
					'[data-testid="agents-update-all"]',
				) as HTMLButtonElement
			).click(),
		);
		expect(stageSpy).toHaveBeenCalledTimes(1);
		const [line, opts] = stageSpy.mock.calls[0] as [
			string,
			{ fresh: boolean; onEnd: () => void },
		];
		expect(line).toBe("claude update; opencode upgrade; exit");
		expect(opts.fresh).toBe(true);
		await act(async () => opts.onEnd());
		expect(checkHarnessSpy.mock.calls).toEqual([
			[{ id: "claude-code" }],
			[{ id: "opencode" }],
		]);
	});

	it("one due update shows no Update all", async () => {
		Object.assign(mockHarnesses[0], {
			update: { command: "claude update" },
			versionVsTested: "older",
		});
		Object.assign(mockHarnesses[2], {
			update: { command: "opencode upgrade" },
		});
		await act(async () => root.render(<HarnessSettings />));
		expect(
			container.querySelector('[data-testid="agents-update-all"]'),
		).toBeNull();
	});
});

describe("HarnessSettings update mark", () => {
	afterEach(() => {
		managed.rows = [];
	});

	it("marks the agent with an update, not the one that can only roll back", async () => {
		managed.rows = [
			{ agent: "opencode", target: "cli", update: { version: "1.3.0" } },
			{
				agent: "claude-code",
				target: "cli",
				update: null,
				rollback: { active: "2.0.0", previous: "1.9.0" },
			},
		];
		await act(async () => root.render(<HarnessSettings />));
		expect(
			Array.from(
				container.querySelectorAll('[data-testid^="harness-update-"]'),
				(mark) => [mark.getAttribute("data-testid"), mark.textContent],
			),
		).toEqual([["harness-update-opencode", "Update available"]]);
	});
});

describe("HarnessSettings failed update check", () => {
	afterEach(() => {
		managed.failed = false;
	});

	it("says so, with a Retry that reads the list again", async () => {
		managed.failed = true;
		managed.refetch.mockReset();
		await act(async () => root.render(<HarnessSettings />));
		const line = container.querySelector(
			'[data-testid="harness-updates-error"]',
		);
		expect(line?.textContent).toBe("Couldn't check for agent updates. Retry");
		const retry = line?.querySelector("button");
		expect(retry?.textContent).toBe("Retry");
		await act(async () => retry?.click());
		expect(managed.refetch.mock.calls).toEqual([[]]);
	});
});

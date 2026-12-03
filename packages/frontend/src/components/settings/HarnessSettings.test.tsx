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
	orpc: { usage: { enforcement: { queryOptions: () => ({}) } } },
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
		accessLevels: {} as Partial<Record<HarnessId, AccessLevel>>,
	},
	setting: "claude-code",
	customModels: { "claude-code": ["gw-a"] } as Record<string, string[]>,
	isLoading: false,
	isError: false,
};

vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => mockChoice,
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
	root = createRoot(container);
	mutateSpy.mockClear();
	mutateAsyncSpy.mockClear();
	mutateAsyncSpy.mockResolvedValue(undefined);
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

describe("Permissions → Alert runs (#1020, #1101 cat 18)", () => {
	it("keeps the GitHub token off by default; turning it on states the risk and saves only after the second confirm", async () => {
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		const row = container.querySelector(
			'[data-testid="harness-unattended-github-row"]',
		);
		expect(row?.textContent).toContain("Only threads you start");
		expect(
			container.querySelector('[data-testid="harness-unattended-github-risk"]')
				?.textContent,
		).toBe("Risk: a run nobody watches can push and comment as you.");
		const toggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="harness-unattended-github"]',
		);
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		await act(async () => {
			toggle?.click();
		});
		expect(mutateSpy).not.toHaveBeenCalled();
		const ok = document.querySelector<HTMLButtonElement>(
			'[data-testid="harness-unattended-github-confirm-ok"]',
		);
		expect(ok?.textContent).toBe("Keep the token");
		await act(async () => {
			ok?.click();
		});
		expect(mutateSpy).toHaveBeenCalledWith({ unattendedGithub: true });
		expect(
			container.querySelector('[data-testid="harness-alert-asks"]')
				?.textContent,
		).toContain("Decide for me");
	});

	it("is read-only on a paired device and says so on the row", async () => {
		mockSettings.canEditRuntime = false;
		try {
			await act(async () => {
				root.render(<PermissionsSettings />);
			});
			expect(
				container.querySelector<HTMLButtonElement>(
					'[data-testid="harness-unattended-github"]',
				)?.disabled,
			).toBe(true);
			expect(
				container.querySelector<HTMLButtonElement>(
					'[data-testid="harness-alert-asks"]',
				)?.disabled,
			).toBe(true);
			expect(
				container.querySelector(
					'[data-testid="harness-alert-asks-row"] [data-testid="host-only"]',
				)?.textContent,
			).toBe("Only the computer running PrismaLens can change this.");
		} finally {
			delete mockSettings.canEditRuntime;
		}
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

describe("HarnessSettings unattended turn limit (#1334)", () => {
	const row = () =>
		container.querySelector(
			'[data-testid="harness-unattended-turn-limit-row"]',
		);
	const select = () =>
		container.querySelector<HTMLButtonElement>(
			'[data-testid="harness-unattended-turn-limit"]',
		);
	const aboutOf = () =>
		Array.from(
			row()?.querySelectorAll('[data-testid="setting-about"]') ?? [],
			(e) => e.getAttribute("aria-description"),
		).join("\n");

	it("reads 15 minutes when nothing is saved, and says threads a person starts have no limit", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		expect(row()?.textContent).toContain("Unattended turn limit");
		expect(select()?.textContent).toBe("15 minutes");
		expect(select()?.disabled).toBe(false);
		expect(aboutOf()).toContain(
			"How long an alert's or a schedule's turn may run. Threads you start have no limit.",
		);
	});

	it("shows the saved limit, in hours from 60 minutes up", async () => {
		mockSettings.unattendedTurnMinutes = 30;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(select()?.textContent).toBe("30 minutes");
			mockSettings.unattendedTurnMinutes = 60;
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(select()?.textContent).toBe("1 hour");
			mockSettings.unattendedTurnMinutes = 240;
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(select()?.textContent).toBe("4 hours");
		} finally {
			delete mockSettings.unattendedTurnMinutes;
		}
	});

	it("offers Reset only when it is not 15, and Reset saves null", async () => {
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		expect(row()?.textContent).not.toContain("Reset");
		mockSettings.unattendedTurnMinutes = 120;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			const reset = Array.from(row()?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent === "Reset",
			);
			expect(reset).toBeTruthy();
			await act(async () => {
				reset?.click();
			});
			expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);
			expect(mutateAsyncSpy).toHaveBeenCalledWith({
				unattendedTurnMinutes: null,
			});
		} finally {
			delete mockSettings.unattendedTurnMinutes;
		}
	});

	const reset = () =>
		Array.from(row()?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent === "Reset",
		);

	/** Opens the select and picks `label`, the way a pointer does. */
	async function pick(label: string) {
		await act(async () => {
			select()?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					ctrlKey: false,
					pointerType: "mouse",
				}),
			);
		});
		const option = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="option"]'),
		).find((o) => o.textContent === label);
		if (!option) throw new Error(`no option ${label}`);
		await act(async () => {
			option.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			option.dispatchEvent(
				new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
			);
		});
	}

	it("saves one change at a time in click order: a Reset pressed while a selection is still saving waits for it, and is the last save", async () => {
		let settleFirst: () => void = () => {};
		mutateAsyncSpy.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					settleFirst = resolve;
				}),
		);
		await act(async () => {
			root.render(<HarnessSettings />);
		});
		await pick("30 minutes");
		expect(mutateAsyncSpy.mock.calls).toEqual([
			[{ unattendedTurnMinutes: 30 }],
		]);

		// The row shows what is saved or on its way; Reset is offered, and pressed.
		mockSettings.unattendedTurnMinutes = 30;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			await act(async () => {
				reset()?.click();
			});
			// The first save has not settled, so the second is not sent.
			await act(async () => {
				await Promise.resolve();
			});
			expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);

			await act(async () => {
				settleFirst();
			});
			expect(mutateAsyncSpy.mock.calls).toEqual([
				[{ unattendedTurnMinutes: 30 }],
				[{ unattendedTurnMinutes: null }],
			]);
		} finally {
			delete mockSettings.unattendedTurnMinutes;
		}
	});

	it("a save that fails does not hold back the next one", async () => {
		let failFirst: (e: Error) => void = () => {};
		mutateAsyncSpy.mockImplementationOnce(
			() =>
				new Promise<void>((_resolve, reject) => {
					failFirst = reject;
				}),
		);
		mockSettings.unattendedTurnMinutes = 30;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			await act(async () => {
				reset()?.click();
			});
			await act(async () => {
				reset()?.click();
			});
			expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);
			await act(async () => {
				failFirst(new Error("offline"));
			});
			expect(mutateAsyncSpy.mock.calls).toEqual([
				[{ unattendedTurnMinutes: null }],
				[{ unattendedTurnMinutes: null }],
			]);
		} finally {
			delete mockSettings.unattendedTurnMinutes;
		}
	});

	it("is read-only on a paired device, and says who can change it", async () => {
		mockSettings.canEditRuntime = false;
		try {
			await act(async () => {
				root.render(<HarnessSettings />);
			});
			expect(select()?.disabled).toBe(true);
			expect(
				row()?.querySelector('[data-testid="host-only"]')?.textContent,
			).toBe("Only the computer running PrismaLens can change this.");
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
	it("shows Wait for me on the alert-asks row when that is the setting", async () => {
		mockSettings.alertAsks = "wait";
		try {
			await act(async () => {
				root.render(<PermissionsSettings />);
			});
			expect(
				container.querySelector('[data-testid="harness-alert-asks"]')
					?.textContent,
			).toBe("Wait for me");
		} finally {
			delete mockSettings.alertAsks;
		}
	});

	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("lists a level select for each agent that can run, with PrismaLens's pick and the agent's note", async () => {
		await act(async () => {
			root.render(<PermissionsSettings />);
		});
		const row = container.querySelector(
			'[data-testid="permissions-agent-claude-code"]',
		);
		expect(row?.textContent).toContain("Ask always, PrismaLens's pick.");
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
		const alertRow = container.querySelector(
			'[data-testid="permissions-alert-level"]',
		);
		// 729edb0d1: a setting's sentence is its label's hint, not a ? button.
		expect(
			Array.from(
				alertRow?.querySelectorAll('[data-testid="setting-about"]') ?? [],
				(e) => e.getAttribute("aria-description"),
			).join("\n"),
		).toContain(
			"Auto: nobody is there to answer, so an alert run never asks for more",
		);
	});

	it("reads Auto, set here, and offers Reset when a level is saved", async () => {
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

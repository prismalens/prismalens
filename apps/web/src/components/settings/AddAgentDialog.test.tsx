// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type HarnessStatus, HarnessStatusSchema } from "@prismalens/wire";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPanel } from "@/components/terminal/TerminalPanel";
import { terminalStore } from "@/lib/terminal/store";
import { AddAgentDialog, tileState } from "./AddAgentDialog";

const mutateAsync = vi.fn();
const checkAsync = vi.fn();
/** The update's `mutate`, as a pick calls it with its own callbacks. */
const updateMutate = vi.fn();
/** Agents Settings has Off. */
let offIds: string[] = [];
let tileAgent: HarnessStatus | undefined;
const navigate = vi.fn();
let settings: Record<string, unknown> = {};

const status = (over: Partial<HarnessStatus>): HarnessStatus => ({
	id: "codex",
	label: "Codex",
	binary: "codex-acp",
	installed: true,
	runnable: true,
	tested: null,
	install: "npm i -g @openai/codex",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "`codex login`, or `OPENAI_API_KEY` in env",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "codex",
	configDir: { envKey: "CODEX_HOME", shownDefault: "~/.codex" },
	providerKeys: ["CODEX_API_KEY", "OPENAI_API_KEY"],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: null,
	...over,
});

const checked = (
	outcome: NonNullable<HarnessStatus["checked"]>["outcome"],
	detail: string,
) => ({
	at: "",
	outcome,
	detail,
	version: null,
	companionVersion: null,
	servedModel: null,
	effort: null,
	modes: null,
	efforts: null,
	images: false,
	sandbox: null,
});

const harnesses: HarnessStatus[] = [
	status({
		id: "claude-code",
		label: "Claude Code",
		checked: checked("answers-acp", "answers ACP"),
	}),
	status({
		id: "codex",
		label: "Codex",
		runnable: false,
		checked: checked("sign-in-needed", "sign in needed"),
	}),
	status({
		id: "opencode",
		label: "OpenCode",
		loginHint: "`opencode auth login`, or a provider key in env",
		installed: false,
		runnable: false,
	}),
	status({
		id: "cursor",
		label: "Cursor",
		runnable: false,
		loginHint: "`cursor-agent login`, or `CURSOR_API_KEY` in env",
		providerKeys: ["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"],
		checked: checked("failed-to-start", "failed to start"),
	}),
	status({
		id: "grok",
		label: "Grok Build",
		runnable: false,
		checked: checked("sign-in-needed", "sign in needed"),
	}),
	status({
		id: "copilot",
		label: "GitHub Copilot",
		installed: false,
		runnable: false,
		windowsOnlyPath: "/mnt/c/x/copilot",
	}),
	status({
		id: "local",
		label: "Local agent",
		installed: false,
		runnable: false,
		cliBinary: "",
		configDir: null,
	}),
];

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: (tileAgent ? [tileAgent] : harnesses).map((h) =>
				offIds.includes(h.id) ? { ...h, off: true } : h,
			),
			selection: { harness: "claude-code" },
		},
		isLoading: false,
	}),
	useHarnessSettings: () => ({ data: settings, isLoading: false }),
	useUpdateHarnessSettings: () => ({
		mutate: updateMutate,
		mutateAsync,
		isPending: false,
		error: null,
	}),
	useCheckHarness: () => ({
		mutate: vi.fn(),
		mutateAsync: checkAsync,
		isPending: false,
	}),
}));
type Install = {
	offer: { version: string; source: string; size: number } | null;
	job:
		| {
				agent: string;
				id: string;
				phase: string;
				version: string;
				outcome?: { result: "failed" | "cancelled" };
		  }
		| undefined;
};
const installDefault = (): Install => ({ offer: null, job: undefined });
let install: Install = installDefault();
const installStart = vi.fn();
const installCancel = vi.fn();
vi.mock("@/lib/api/hooks/use-managed-agents", () => ({
	useManagedInstall: () => ({
		...install,
		start: installStart,
		cancel: installCancel,
		pending: false,
		error: null,
	}),
	installText: () => "Download status",
}));
vi.mock("./use-about", () => ({
	useAbout: () => ({
		// As About sends it: `os` is for reading, `platform` is Node's name.
		data: {
			runtime: {
				node: "v24",
				os: "Windows_NT 10.0.22631",
				platform: "win32",
				arch: "x64",
			},
		},
	}),
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	Link: () => null,
}));
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
	useTerminalCheck: () => ({
		availability: { available: true },
		failed: false,
		retry: vi.fn(),
	}),
}));
vi.mock("@/components/terminal/TerminalView", () => ({
	TerminalView: () => null,
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ isMutating: () => 0 }),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		customModels: {},
		hiddenModels: {},
		modelOrder: {},
		favourites: [],
	}),
	modelName: (_h: unknown, id: string) => id,
}));

const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const q = (id: string) =>
	document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = async (id: string) => {
	await act(async () => q(id)?.click());
};
const typeInto = async (id: string, value: string) => {
	await act(async () => {
		const input = q(id) as HTMLInputElement;
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
};

beforeEach(async () => {
	settings = { harness: "auto", canEditRuntime: true };
	install = installDefault();
	installStart.mockReset();
	installCancel.mockReset();
	offIds = [];
	tileAgent = undefined;
	updateMutate.mockReset();
	mutateAsync.mockReset().mockResolvedValue({});
	checkAsync.mockReset();
	navigate.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});
const render = async () => {
	await act(async () =>
		root.render(<AddAgentDialog open onOpenChange={vi.fn()} />),
	);
};

describe("Add agent tiles (#907)", () => {
	it("keeps the footer outside the scrolling body", async () => {
		await render();
		const panel = q("add-agent-dialog");
		const body = panel?.querySelector(".min-h-0.flex-1.overflow-y-auto");
		const next = q("add-agent-next");
		expect(panel?.classList.contains("flex")).toBe(true);
		expect(panel?.classList.contains("flex-col")).toBe(true);
		expect(panel?.classList.contains("overflow-hidden")).toBe(true);
		expect(body?.contains(q("step-list"))).toBe(false);
		expect(body?.contains(q("add-agent-tile-codex"))).toBe(true);
		expect(body).not.toBeNull();
		expect(next).not.toBeNull();
		expect(body?.contains(next)).toBe(false);
	});
	it("names each supported agent's state in a neutral word, plus Local ACP command", async () => {
		await render();
		expect(q("add-agent-tile-claude-code-state")?.textContent).toBe("Ready");
		expect(q("add-agent-tile-codex-state")?.textContent).toBe("Sign-in needed");
		expect(q("add-agent-tile-opencode-state")?.textContent).toBe(
			"Not installed",
		);
		expect(q("add-agent-tile-copilot-state")?.textContent).toBe(
			"Windows install, can't run in WSL",
		);
		expect(q("add-agent-tile-local")?.textContent).toContain(
			"Local ACP command",
		);
		expect(tileState(status({ checked: null }))).toBe("Ready");
	});

	it("offers Grok Build and not Cursor (legacy), whose terms bar automated use", async () => {
		await render();
		expect(q("add-agent-tile-grok")?.textContent).toContain("Grok Build");
		expect(q("add-agent-tile-grok-state")?.textContent).toBe("Sign-in needed");
		expect(q("add-agent-tile-cursor")).toBeNull();
		expect(q("add-agent-tile-cursor-state")).toBeNull();
	});

	it("searches the ACP registry under the tiles, without the agents the tiles already are (#911)", async () => {
		await render();
		expect(q("acp-registry")).not.toBeNull();
		const steps = document.body.querySelectorAll(
			'[data-testid="step-list"] li',
		);
		expect(steps[0]?.getAttribute("aria-current")).toBe("step");
		await typeInto("acp-registry-search", "codex");
		const names = Array.from(
			document.body.querySelectorAll('[data-testid="acp-registry-entry"]'),
		).map((e) => e.textContent);
		expect(names.some((n) => n?.startsWith("Codex"))).toBe(false);
	});

	it("a registry agent shows this host's one install line and why Next is off (#1180)", async () => {
		await render();
		await typeInto("acp-registry-search", "amp");
		await click("acp-registry-entry");
		const lines = Array.from(
			document.body.querySelectorAll('[data-testid="acp-registry-install"]'),
		).map((e) => e.textContent);
		expect(lines).toEqual([
			expect.stringContaining(
				"https://github.com/tao12345666333/amp-acp/releases/download/v0.13.0/amp-acp-windows-x86_64.zip",
			),
		]);
		expect(lines[0]).not.toContain("windows-x86_64:");
		expect(q("acp-registry-install-other")).toBeNull();
		await click("acp-registry-other");
		expect(
			document.body.querySelectorAll(
				'[data-testid="acp-registry-install-other"]',
			),
		).toHaveLength(5);
		expect((q("add-agent-next") as HTMLButtonElement).disabled).toBe(true);
		expect(q("add-agent-next-why")?.textContent).toBe(
			"Install it, then pick Local ACP command",
		);
	});

	it("an uninstalled tile keeps Next on, for its binary path step (#1180)", async () => {
		await render();
		await click("add-agent-tile-opencode");
		expect((q("add-agent-next") as HTMLButtonElement).disabled).toBe(false);
		expect(q("add-agent-next-why")).toBeNull();
	});

	it("opens a ready agent's page at once", async () => {
		await render();
		await click("add-agent-tile-claude-code");
		expect(navigate).toHaveBeenCalledWith({
			to: "/settings",
			search: { tab: "agent", agent: "claude-code" },
		});
	});

	it("stops on a ready agent running the user's own binary, to offer PrismaLens's copy", async () => {
		install = {
			offer: { version: "1.2.3", source: "npm", size: 123_000_000 },
			job: undefined,
		};
		tileAgent = status({
			id: "claude-code",
			label: "Claude Code",
			checked: checked("answers-acp", "answers ACP"),
			readiness: {
				ready: true,
				shared: false,
				state: "ready",
				missing: null,
				binary: { source: "own", version: "2.1.4", path: "/opt/claude" },
			},
		} as Partial<HarnessStatus>);
		await render();
		await click("add-agent-tile-claude-code");
		const text = document.body.textContent ?? "";
		const installButton = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === "Install PrismaLens's copy",
		);
		expect({
			navigated: navigate.mock.calls,
			own: text.includes("2.1.4") && text.includes("/opt/claude"),
			offered: text.includes("1.2.3"),
			button: installButton?.disabled,
		}).toEqual({ navigated: [], own: true, offered: true, button: false });
	});
});

describe("Add agent tiles read the agent's readiness (#1486)", () => {
	it.each([
		{
			name: "an installed adapter whose companion is missing",
			state: "missing",
			missing: "codex",
			last: checked("answers-acp", "answers ACP"),
			word: "Not installed",
		},
		{
			name: "an unchecked agent",
			state: "unchecked",
			missing: null,
			last: null,
			word: "Not checked yet",
		},
		{
			name: "an agent whose login was not read",
			state: "login-unread",
			missing: null,
			last: checked("answers-acp", "answers ACP"),
			word: "Sign-in not checked",
		},
	] as const)(
		"says $word for $name",
		async ({ state, missing, last, word }) => {
			const readiness = { ready: false, shared: false, state, missing };
			const agent = HarnessStatusSchema.parse(
				status({ installed: true, checked: last, readiness }),
			);
			expect(agent.readiness).toEqual(readiness);
			tileAgent = agent;
			await render();
			expect(q(`add-agent-tile-${agent.id}-state`)?.textContent).toBe(word);
		},
	);
});

describe("Add agent after a reset (#1180)", () => {
	function Reopens() {
		const [open, setOpen] = useState(true);
		return (
			<>
				<button
					type="button"
					data-testid="reopen"
					onClick={() => setOpen(true)}
				>
					Reopen
				</button>
				<AddAgentDialog open={open} onOpenChange={setOpen} />
			</>
		);
	}

	it("forgets the registry agent picked before it was closed", async () => {
		await act(async () => root.render(<Reopens />));
		await typeInto("acp-registry-search", "amp");
		await click("acp-registry-entry");
		await click("add-agent-tile-local");
		await typeInto("add-agent-command", "/usr/bin/node");
		await click("add-agent-next");
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		// The typed command asks before it is dropped.
		await click("add-agent-dialog-discard-ok");
		expect(q("add-agent-dialog")).toBeNull();
		await click("reopen");
		expect(q("acp-registry")).not.toBeNull();
		expect(q("add-agent-next-why")).toBeNull();
	});
});

describe("Add agent steps (#907)", () => {
	it("walks a signed-out agent through its sign-in command, its key, and Check and add", async () => {
		checkAsync.mockResolvedValue({
			outcome: "sign-in-needed",
			detail: "sign in needed",
		});
		await render();
		await click("add-agent-tile-codex");
		await click("add-agent-next");
		expect(q("add-agent-copy")?.textContent).toContain("codex login");
		// The finished step ticks, the current one is marked (#935's StepList).
		const steps = document.body.querySelectorAll(
			'[data-testid="step-list"] li',
		);
		expect(steps[0]?.hasAttribute("data-done")).toBe(true);
		expect(steps[1]?.getAttribute("aria-current")).toBe("step");
		expect(steps[2]?.hasAttribute("data-done")).toBe(false);
		// No check has answered, so nothing says it is signed in (#1171).
		expect(q("env-signin-warning")).toBeNull();
		await typeInto("add-agent-key", "sk-1");
		await click("add-agent-next");
		expect(mutateAsync).toHaveBeenCalledWith({
			env: { codex: { OPENAI_API_KEY: "sk-1" } },
		});
		expect(q("add-agent-config")).not.toBeNull();
		await click("add-agent-check-and-add");
		expect(checkAsync).toHaveBeenCalledWith({ id: "codex" });
		// Not passing still lists it and opens its page (#1171 R1).
		expect(mutateAsync).toHaveBeenCalledWith({ added: { codex: true } });
		expect(navigate).toHaveBeenCalledWith({
			to: "/settings",
			search: { tab: "agent", agent: "codex" },
		});
	});

	it("keeps a typed key and asks which key it is before advancing (#911)", async () => {
		await render();
		await click("add-agent-tile-opencode");
		await click("add-agent-next");
		await typeInto("add-agent-key", "sk-1");
		await click("add-agent-next");
		expect(q("add-agent-error")?.textContent).toBe("Pick which key this is.");
		expect((q("add-agent-key") as HTMLInputElement).value).toBe("sk-1");
		expect(mutateAsync).not.toHaveBeenCalled();
		expect(q("add-agent-config")).toBeNull();
	});

	it("offers the install command for an agent that isn't installed, and Next stays on", async () => {
		await render();
		await click("add-agent-tile-opencode");
		await click("add-agent-next");
		expect(q("add-agent-verdict")?.textContent).toContain("Not installed.");
		expect(q("add-agent-copy")?.textContent).toContain(
			"npm i -g @openai/codex",
		);
		expect((q("add-agent-next") as HTMLButtonElement).disabled).toBe(false);
	});

	it("refuses shell operators in a local command's arguments, and saves it parsed", async () => {
		await render();
		await click("add-agent-tile-local");
		await typeInto("add-agent-command", "/usr/bin/node");
		await typeInto("add-agent-args", "agent.mjs | tee log");
		await click("add-agent-next");
		expect(q("add-agent-error")?.textContent).toBe(
			"Arguments can't hold shell operators.",
		);
		expect(mutateAsync).not.toHaveBeenCalled();
		await typeInto("add-agent-args", 'agent.mjs --name "my agent"');
		await click("add-agent-next");
		expect(mutateAsync).toHaveBeenCalledWith({
			localAgent: {
				command: "/usr/bin/node",
				args: ["agent.mjs", "--name", "my agent"],
			},
		});
	});

	it("reads the Config step only, and hides the key field, on a paired device", async () => {
		settings = { harness: "auto", canEditRuntime: false };
		await render();
		await click("add-agent-tile-codex");
		await click("add-agent-next");
		expect(q("add-agent-api-key")).toBeNull();
		await click("add-agent-next");
		expect((q("runtime-binary-input") as HTMLInputElement).readOnly).toBe(true);
		expect(document.body.textContent).toContain(
			"Only the owner can change what an agent runs.",
		);
	});
});

describe("Add agent discard after a step saved", () => {
	it("closes on Escape at the next step when nothing was typed there", async () => {
		const onOpenChange = vi.fn();
		await act(async () =>
			root.render(<AddAgentDialog open onOpenChange={onOpenChange} />),
		);
		await click("add-agent-tile-local");
		await typeInto("add-agent-command", "/usr/bin/node");
		await click("add-agent-next");
		expect(mutateAsync).toHaveBeenCalledWith({
			localAgent: { command: "/usr/bin/node", args: [] },
		});
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(document.querySelector("[role=alertdialog]")).toBeNull();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});

describe("Add agent from first-run onboarding (#1239)", () => {
	const finish = async (
		onListed: (id: string) => void,
		onOpenChange: (o: boolean) => void,
	) => {
		await act(async () =>
			root.render(
				<AddAgentDialog open onOpenChange={onOpenChange} onListed={onListed} />,
			),
		);
		await click("add-agent-tile-codex");
		await click("add-agent-next");
		await click("add-agent-next");
		await click("add-agent-check-and-add");
	};

	it("hands a sign-in-needed agent to onListed and closes, without opening Settings", async () => {
		checkAsync.mockResolvedValue({
			outcome: "sign-in-needed",
			detail: "sign in needed",
		});
		const onListed = vi.fn();
		const onOpenChange = vi.fn();
		await finish(onListed, onOpenChange);
		expect(mutateAsync).toHaveBeenCalledWith({ added: { codex: true } });
		expect(onListed).toHaveBeenCalledWith("codex");
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(navigate).not.toHaveBeenCalled();
	});

	it("hands an agent whose check passes to onListed and closes", async () => {
		checkAsync.mockResolvedValue({
			outcome: "answers-acp",
			detail: "answers ACP",
		});
		const onListed = vi.fn();
		const onOpenChange = vi.fn();
		await finish(onListed, onOpenChange);
		expect(onListed).toHaveBeenCalledWith("codex");
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(navigate).not.toHaveBeenCalled();
	});
});

function Dismissible({ onListed }: { onListed?: (id: string) => void }) {
	const [open, setOpen] = useState(true);
	return (
		<AddAgentDialog open={open} onOpenChange={setOpen} onListed={onListed} />
	);
}

describe("Add agent dismissed while Check and add is still working (#1557)", () => {
	const toCheck = async (onListed?: (id: string) => void) => {
		await act(async () => root.render(<Dismissible onListed={onListed} />));
		await click("add-agent-tile-codex");
		await click("add-agent-next");
		await click("add-agent-next");
		await click("add-agent-check-and-add");
	};
	const dismiss = async () => {
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(q("add-agent-dialog")).toBeNull();
	};

	it("hands nothing to onListed when the check passes after dismissal", async () => {
		let answer!: (v: unknown) => void;
		checkAsync.mockImplementation(
			() =>
				new Promise((r) => {
					answer = r;
				}),
		);
		const onListed = vi.fn();
		await toCheck(onListed);
		expect(checkAsync.mock.calls).toEqual([[{ id: "codex" }]]);
		await dismiss();
		await act(async () =>
			answer({ outcome: "answers-acp", detail: "answers ACP" }),
		);
		expect([onListed.mock.calls, navigate.mock.calls]).toEqual([[], []]);
	});

	it.each([
		{ from: "first run", listens: true },
		{ from: "Settings", listens: false },
	])(
		"neither calls onListed nor navigates when listing a signed-out agent finishes after dismissal, from $from",
		async ({ listens }) => {
			checkAsync.mockResolvedValue({
				outcome: "sign-in-needed",
				detail: "sign in needed",
			});
			let saved!: (v: unknown) => void;
			mutateAsync.mockImplementation(
				() =>
					new Promise((r) => {
						saved = r;
					}),
			);
			const onListed = vi.fn();
			await toCheck(listens ? onListed : undefined);
			expect(mutateAsync.mock.calls).toEqual([[{ added: { codex: true } }]]);
			await dismiss();
			await act(async () => saved({}));
			expect([onListed.mock.calls, navigate.mock.calls]).toEqual([[], []]);
		},
	);
});

describe("Add agent picking an Off agent from first-run onboarding (#1239)", () => {
	const open = async (
		onListed: (id: string) => void,
		onOpenChange: (o: boolean) => void = vi.fn(),
	) => {
		offIds = ["codex"];
		await act(async () =>
			root.render(
				<AddAgentDialog open onOpenChange={onOpenChange} onListed={onListed} />,
			),
		);
	};

	it("turns the agent on and hands it to onListed on a normal pick", async () => {
		updateMutate.mockImplementation(
			(_: unknown, o: { onSuccess?: () => void }) => o.onSuccess?.(),
		);
		const onListed = vi.fn();
		await open(onListed);
		await click("add-agent-tile-codex");
		expect([
			updateMutate.mock.calls.map(([v]) => v),
			onListed.mock.calls,
		]).toEqual([[{ off: { codex: false } }], [["codex"]]]);
	});

	it("shows the error text in the dialog when the enable write fails, and hands nothing on", async () => {
		updateMutate.mockImplementation(
			(_: unknown, o: { onError?: (e: unknown) => void }) =>
				o.onError?.(new Error("Settings could not be saved: disk full")),
		);
		const onListed = vi.fn();
		await open(onListed);
		await click("add-agent-tile-codex");
		expect([q("add-agent-error")?.textContent, onListed.mock.calls]).toEqual([
			"Settings could not be saved: disk full",
			[],
		]);
	});

	it("hands nothing on when the dialog is dismissed while the enable is still saving", async () => {
		let saved: (() => void) | undefined;
		updateMutate.mockImplementation(
			(_: unknown, o: { onSuccess?: () => void }) => {
				saved = o.onSuccess;
			},
		);
		const onListed = vi.fn();
		const onOpenChange = vi.fn();
		await open(onListed, onOpenChange);
		await click("add-agent-tile-codex");
		const cancel = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent === "Cancel",
		);
		await act(async () => cancel?.click());
		await act(async () => saved?.());
		expect([onOpenChange.mock.calls, onListed.mock.calls]).toEqual([
			[[false]],
			[],
		]);
	});
});

describe("Add agent managed install of a missing agent", () => {
	const offer = { version: "1.2.3", source: "npm", size: 123_000_000 };
	const button = (label: string) =>
		[...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.includes(label),
		) as HTMLButtonElement | undefined;
	/** The enabled button whose whole text is `label`. */
	const need = (label: string) => {
		const b = button(label);
		expect(b?.textContent?.trim()).toBe(label);
		expect(b?.disabled).toBe(false);
		return b as HTMLButtonElement;
	};
	const pressNeeded = async (label: string) => {
		const b = need(label);
		await act(async () => b.click());
	};
	beforeEach(() => {
		tileAgent = status({
			id: "opencode",
			label: "OpenCode",
			loginHint: "`opencode auth login`, or a provider key in env",
			installed: false,
			runnable: false,
			install: "npm i -g opencode-ai",
		});
	});
	const stepOne = async () => {
		await render();
		await click("add-agent-tile-opencode");
		await click("add-agent-next");
	};
	const job = (
		phase: string,
		outcome?: { result: "failed" | "cancelled" },
	) => ({
		agent: "opencode",
		id: "run",
		phase,
		version: "1.2.3",
		outcome,
	});

	it("offers Install for me with version, source and size, and Use mine opens the command", async () => {
		install = { offer, job: undefined };
		await stepOne();
		need("Install for me");
		const text = document.body.textContent ?? "";
		expect(text).toContain("1.2.3");
		expect(text).toContain("npm");
		expect(text).toContain("123 MB");
		await pressNeeded("Use mine");
		expect(q("add-agent-copy")?.textContent).toContain("npm i -g opencode-ai");
	});

	it("starts the install with no arguments", async () => {
		install = { offer, job: undefined };
		await stepOne();
		await pressNeeded("Install for me");
		expect(installStart.mock.calls).toEqual([[]]);
	});

	it("shows Cancel download, not Retry, on a live job, and Cancel calls cancel()", async () => {
		install = { offer, job: job("downloading") };
		await stepOne();
		expect(button("Retry")).toBeUndefined();
		await pressNeeded("Cancel download");
		expect(installCancel.mock.calls).toEqual([[]]);
	});

	it.each([
		["failed", job("finished", { result: "failed" })],
		["cancelled", job("finished", { result: "cancelled" })],
	] as const)(
		"a %s job offers Retry and Use mine with the command",
		async (_n, finished) => {
			install = { offer, job: finished };
			await stepOne();
			need("Retry");
			expect(button("Cancel download")).toBeUndefined();
			await pressNeeded("Use mine");
			expect(q("add-agent-copy")?.textContent).toContain(
				"npm i -g opencode-ai",
			);
		},
	);

	it("offers no install when the hook has no offer and no job", async () => {
		await stepOne();
		expect(button("Install for me")).toBeUndefined();
		expect(q("add-agent-copy")?.textContent).toContain("npm i -g opencode-ai");
	});
});

describe("Run in terminal inside Add agent (#931)", () => {
	function WithTerminal() {
		const [open, setOpen] = useState(true);
		return (
			<>
				<TerminalPanel />
				<AddAgentDialog open={open} onOpenChange={setOpen} />
			</>
		);
	}

	it("closes the dialog so the staged line under it can be used, and focuses that line", async () => {
		for (const tab of terminalStore.get().tabs) terminalStore.closeTab(tab.id);
		await act(async () => root.render(<WithTerminal />));
		await click("add-agent-tile-opencode");
		await click("add-agent-next");
		await click("run-in-terminal");
		await act(() => new Promise((r) => setTimeout(r, 50)));
		expect(q("add-agent-dialog")).toBeNull();
		const line = q("terminal-draft")?.querySelector("input");
		expect(line?.value).toBe("npm i -g @openai/codex");
		expect(document.activeElement).toBe(line);
	});
});

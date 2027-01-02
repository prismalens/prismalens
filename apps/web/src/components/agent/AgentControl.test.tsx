// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import { act, type ComponentProps, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { pickerList } from "@/components/kit/Picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import { waitForUi } from "@/test/wait-for-ui";
import { AgentControl } from "./AgentControl";

const h = vi.hoisted(() => ({
	harnesses: [] as unknown[],
	failed: false,
	reload: vi.fn(),
	check: {} as object,
	list: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () =>
		h.failed
			? { data: undefined, isLoading: false, isError: true, refetch: h.reload }
			: { data: { harnesses: h.harnesses }, isLoading: false },
	useHarnessSettings: () => ({ data: {}, isLoading: false }),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn(), isPending: false }),
	useCheckHarness: () => ({ mutate: h.list, isPending: false, ...h.check }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const level = (id: string, name: string, isDefault = false) => ({
	id,
	name,
	default: isDefault,
});
const make = (
	id: string,
	label: string,
	facts: object,
	modes: string[] | null = null,
) =>
	({
		id,
		label,
		installed: true,
		runnable: true,
		localDefault: { permission: null },
		modelVia: "acp",
		loginHint: "",
		providerSignIn: "na",
		models: {
			source: "harness",
			asOf: "",
			entries: [{ id: "nova", name: "Nova", status: null }],
		},
		checked: {
			outcome: "answers-acp",
			servedModel: "nova",
			efforts: [],
			modes: modes?.map((m) => ({ id: m, name: m })) ?? null,
		},
		modelFacts: { nova: facts },
	}) as unknown as HarnessStatus;

const claude = make("claude-code", "Claude Code", {
	efforts: [
		level("default", "Default", true),
		level("low", "Low"),
		level("high", "High"),
	],
	speed: {
		name: "Speed",
		value: "off",
		choices: [
			{ id: "off", name: "Standard" },
			{ id: "fast", name: "Fast" },
			{ id: "ultrafast", name: "Ultrafast" },
		],
	},
});
const codex = make("codex", "Codex", { efforts: [], speed: null }, [
	"read-only",
	"agent",
	"agent-full-access",
]);

let host: HTMLDivElement;
let root: Root;
beforeAll(async () =>
	pickerList.prime(await import("@/components/kit/PickerList")),
);
beforeEach(() => {
	h.harnesses = [claude, codex];
	h.failed = false;
	h.check = {};
	h.reload.mockClear();
	h.list.mockClear();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

type Props = ComponentProps<typeof AgentControl>;
const draw = async (over: Partial<Props> = {}) => {
	const calls = {
		onPick: vi.fn(),
		onEffort: vi.fn(),
		onSpeed: vi.fn(),
		onLevel: vi.fn(),
	};
	await act(async () =>
		root.render(
			<TooltipProvider>
				<AgentControl
					harness={claude}
					model="nova"
					effort="high"
					speed={null}
					level="supervised"
					{...calls}
					{...over}
				/>
			</TooltipProvider>,
		),
	);
	return calls;
};

const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (id: string) => {
	await act(async () => q(id)!.click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const radios = (menu: string) => [
	...(q(menu)?.querySelectorAll<HTMLElement>("[data-option]") ?? []),
];
const names = (menu: string) =>
	radios(menu).map((r) => r.getAttribute("aria-label"));
const off = (menu: string) =>
	radios(menu)
		.filter((r) => r.getAttribute("aria-disabled") === "true")
		.map((r) => r.getAttribute("aria-label"));
const checked = (menu: string) =>
	radios(menu)
		.filter((r) => r.getAttribute("aria-pressed") === "true")
		.map((r) => r.getAttribute("aria-label"));
const label = (id: string) => q(id)?.getAttribute("aria-label");

describe("the closed control", () => {
	it("is one group naming the model, the effort as a word and the permission", async () => {
		await draw();
		const group = q("agent-control")!;
		expect([group.tagName, group.getAttribute("aria-label")]).toEqual([
			"FIELDSET",
			"Agent, model, effort, speed and permission",
		]);
		expect(label("agent-picker")).toBe("Model: Nova · via Claude Code");
		expect(q("effort-chip")?.textContent).toBe("High");
		expect(label("effort-chip")).toBe("Effort: High");
		expect(label("access-chip")).toBe("Permission: Ask always");
		expect(q("speed-chip")).toBeNull();
	});

	it("names no permission and picks none in the panel while the level is still read", async () => {
		await draw({ level: null });
		expect(label("access-chip")).toBe("Permission: Loading");
		await press("access-chip");
		expect(names("access-menu")).toEqual([
			"Ask always",
			"Auto-accept edits",
			"Auto",
			"Full access",
		]);
		expect(checked("access-menu")).toEqual([]);
	});

	it.each([
		["fast", "Speed: Fast"],
		["ultrafast", "Speed: Ultrafast"],
	])(
		"names the speed %s while it is not the agent's first",
		async (speed, shown) => {
			await draw({ speed });
			expect(label("speed-chip")).toBe(shown);
		},
	);

	it("has no effort word for a model without levels, and says a lowered permission", async () => {
		await draw({ harness: codex, level: "auto-edits" });
		expect(q("effort-chip")).toBeNull();
		expect(label("access-chip")).toBe(
			"Permission: Ask always · Codex doesn't offer Auto-accept edits here",
		);
	});

	it("shows only the agent and model when lean", async () => {
		await draw({ lean: true, speed: "fast" });
		expect(
			[...q("agent-control")!.querySelectorAll("button")].map((b) =>
				b.getAttribute("data-testid"),
			),
		).toEqual(["agent-picker"]);
	});

	it("opens nothing while locked", async () => {
		await draw({ locked: "The agent is working" });
		await press("effort-chip");
		expect(dialog()).toBeNull();
		expect(q("access-chip")?.getAttribute("aria-disabled")).toBe("true");
	});

	it("says the agent's own mode on a tap while locked", async () => {
		await draw({ locked: "The agent is working", ownMode: "Plan" });
		await press("access-chip");
		const said = document.querySelector('[role="tooltip"]')?.textContent;
		expect(said).toContain("The agent is working");
		expect(said).toContain("Plan, the agent's own mode");
	});
});

describe("the dialog", () => {
	it.each(["agent-picker", "effort-chip", "speed-chip", "access-chip"])(
		"opens from %s and closes on the same button",
		async (id) => {
			await draw({ speed: "fast" });
			expect(dialog()).toBeNull();
			await press(id);
			expect(dialog()).not.toBeNull();
			expect(q(id)?.getAttribute("aria-expanded")).toBe("true");
			await press(id);
			expect(dialog()).toBeNull();
		},
	);

	it("returns focus to the agent's button when the pick took its opener away", async () => {
		function Held() {
			const [speed, setSpeed] = useState<string | null>("fast");
			return (
				<TooltipProvider>
					<AgentControl
						harness={claude}
						model="nova"
						effort="high"
						speed={speed}
						level="supervised"
						onPick={vi.fn()}
						onEffort={vi.fn()}
						onSpeed={setSpeed}
						onLevel={vi.fn()}
					/>
				</TooltipProvider>
			);
		}
		await act(async () => root.render(<Held />));
		await press("speed-chip");
		await act(async () => q("speed-off")!.click());
		expect(q("speed-chip")).toBeNull();
		await act(async () => {
			q("speed-off")?.focus();
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await waitForUi(() => expect(dialog()).toBeNull());
		await waitForUi(() =>
			expect(document.activeElement).toBe(q("agent-picker")),
		);
	});

	it("offers a model no check has read the agent's levels, and keeps the thread's own one among them, picked", async () => {
		const read = make("claude-code", "Claude Code", {
			efforts: [],
			speed: null,
		}) as unknown as { checked: object };
		await draw({
			harness: {
				...read,
				checked: {
					...read.checked,
					servedModel: "nova",
					efforts: [level("low", "Low"), level("high", "High")],
				},
			} as unknown as HarnessStatus,
			model: "unread",
			effort: "max",
		});
		await press("effort-chip");
		expect(names("effort-menu")).toEqual(["Low", "High", "max"]);
		expect(off("effort-menu")).toEqual([]);
		expect(checked("effort-menu")).toEqual(["max"]);
	});

	it("opens another agent's models on the one it last had in this thread, and Enter picks it", async () => {
		h.harnesses = [
			claude,
			{
				...codex,
				models: {
					...codex.models,
					entries: [
						{ id: "sol", name: "Sol", status: null },
						{ id: "luna", name: "Luna", status: null },
					],
				},
			} as HarnessStatus,
		];
		const calls = await draw({
			usedBefore: [{ harness: "codex", model: "luna" }],
		});
		await press("agent-picker");
		await press("rail-codex");
		const search = document.querySelector<HTMLElement>("[cmdk-input]")!;
		await act(async () => {
			search.focus();
			search.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(
			calls.onPick.mock.calls.map(([to, model]) => [to.id, model]),
		).toEqual([["codex", "luna"]]);
	});

	it("stays open on a pick", async () => {
		const calls = await draw();
		await press("effort-chip");
		await act(async () => q("speed-fast")!.click());
		await act(async () => q("access-level-full-access")!.click());
		expect(dialog()).not.toBeNull();
		expect(calls.onSpeed.mock.calls).toEqual([["fast"]]);
		expect(calls.onLevel.mock.calls).toEqual([["full-access"]]);
	});

	it("closes on one Escape from an option and returns focus to the opener", async () => {
		await draw();
		await press("access-chip");
		expect(document.activeElement).toBe(q("access-level-supervised"));
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await waitForUi(() => expect(dialog()).toBeNull());
		await waitForUi(() =>
			expect(document.activeElement).toBe(q("access-chip")),
		);
	});

	it("keeps its opener in the page as Tab leaves, so the browser moves on from it", async () => {
		await draw();
		const opener = q("agent-picker");
		await press("agent-picker");
		await act(async () => {
			q("access-level-supervised")?.focus();
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
			);
		});
		await waitForUi(() => expect(dialog()).toBeNull());
		expect(opener?.isConnected).toBe(true);
		expect(document.activeElement).toBe(opener);
	});

	it("on touch closes as Shift+Tab leaves the panel that holds focus, back to its opener", async () => {
		const real = window.matchMedia;
		vi.spyOn(window, "matchMedia").mockImplementation((query) =>
			query === "(pointer: coarse)"
				? ({
						...real(query),
						matches: true,
						addEventListener() {},
						removeEventListener() {},
					} as MediaQueryList)
				: real.call(window, query),
		);
		await draw();
		await press("agent-picker");
		await waitForUi(() => expect(document.activeElement).toBe(dialog()));
		await act(async () => {
			dialog()?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					shiftKey: true,
					bubbles: true,
				}),
			);
		});
		await waitForUi(() => expect(dialog()).toBeNull());
		expect(document.activeElement).toBe(q("agent-picker"));
	});

	it("has the agent's own efforts by its names, its own speeds and four permissions", async () => {
		await draw();
		await press("agent-picker");
		expect(names("effort-menu")).toEqual(["Default", "Low", "High"]);
		expect(off("effort-menu")).toEqual([]);
		expect(names("speed-menu")).toEqual(["Standard", "Fast", "Ultrafast"]);
		expect(off("speed-menu")).toEqual([]);
		expect(names("access-menu")).toEqual([
			"Ask always",
			"Auto-accept edits",
			"Auto",
			"Full access",
		]);
		expect(radios("access-menu").map((r) => r.textContent)).toEqual([
			"Ask",
			"Edits",
			"Auto",
			"Full",
		]);
	});

	it("keeps the rows for an agent with no levels and no speed, and says so in their places", async () => {
		const calls = await draw({ harness: codex, level: "auto-edits" });
		await press("agent-picker");
		expect(q("effort-menu")).toBeNull();
		expect(dialog()?.textContent).toContain("Set by Codex");
		expect(q("speed-menu")).toBeNull();
		expect(dialog()?.textContent).toContain("Nova has no speed choice");
		expect(names("access-menu")).toHaveLength(4);
		expect(off("access-menu")).toEqual(["Auto-accept edits"]);
		// The shown level stands for the stored one that was lowered, so pressing it stores it.
		await act(async () => q("access-level-supervised")!.click());
		expect(calls.onLevel.mock.calls).toEqual([["supervised"]]);
	});

	const facts = { efforts: [], speed: null };
	it.each([
		[
			"Antigravity",
			make("antigravity", "Antigravity", facts, [
				"default",
				"accept-edits",
				"auto",
				"plan",
			]),
			["Ask always", "Auto-accept edits", "Auto", "Full access"],
		],
		[
			"OpenCode",
			make("opencode", "OpenCode", facts, ["build", "plan"]),
			["Ask always", "Auto-accept edits", "Full access"],
		],
	])(
		"offers the levels %s has, and names the one picked",
		async (_label, harness, has) => {
			function Held() {
				const [level, setLevel] = useState<Props["level"]>("full-access");
				return (
					<AgentControl
						harness={harness}
						model="nova"
						effort={null}
						speed={null}
						level={level}
						onPick={() => {}}
						onEffort={() => {}}
						onSpeed={() => {}}
						onLevel={setLevel}
					/>
				);
			}
			await act(async () =>
				root.render(
					<TooltipProvider>
						<Held />
					</TooltipProvider>,
				),
			);
			await press("access-chip");
			const every = [
				["supervised", "Ask always"],
				["auto-edits", "Auto-accept edits"],
				["auto", "Auto"],
				["full-access", "Full access"],
			] as const;
			const offered = every.filter(([, name]) => has.includes(name));
			expect(off("access-menu")).toEqual(
				every.map(([, name]) => name).filter((name) => !has.includes(name)),
			);
			const shown: unknown[] = [];
			for (const [id] of offered) {
				await act(async () => q(`access-level-${id}`)!.click());
				shown.push([label("access-chip"), checked("access-menu")]);
			}
			expect(shown).toEqual(
				offered.map(([, name]) => [`Permission: ${name}`, [name]]),
			);
		},
	);

	it("stores Ask always when it is pressed on a control showing Auto-accept edits lowered to it", async () => {
		const calls = await draw({
			harness: make("claude-code", "Claude Code", facts, [
				"default",
				"bypassPermissions",
			]),
			level: "auto-edits",
		});
		expect(label("access-chip")).toBe(
			"Permission: Ask always · Claude Code doesn't offer Auto-accept edits here",
		);
		await press("access-chip");
		expect(checked("access-menu")).toEqual(["Ask always"]);
		await act(async () => q("access-level-supervised")!.click());
		expect(calls.onLevel.mock.calls).toEqual([["supervised"]]);
	});

	it("disables the permission alone when only it is locked", async () => {
		await draw({ permissionLocked: "Kept from the run" });
		await press("agent-picker");
		expect(off("access-menu")).toHaveLength(4);
		expect(off("speed-menu")).toEqual([]);
	});

	it("marks the agent's own default until a level is picked, and picks it back by its name", async () => {
		const calls = await draw({ effort: null });
		expect(q("effort-chip")?.textContent).toBe("Default");
		await press("effort-chip");
		expect(checked("effort-menu")).toEqual(["Default"]);
		const at = names("effort-menu").indexOf("Default");
		await act(async () => radios("effort-menu")[at]!.click());
		expect(calls.onEffort.mock.calls).toEqual([["default"]]);
	});

	it("calls the option what the agent calls it", async () => {
		const named = codex as unknown as { checked: object };
		await draw({
			harness: {
				...named,
				checked: {
					...named.checked,
					effort: {
						id: "reasoning_effort",
						name: "Reasoning effort",
						values: ["high"],
						default: "high",
					},
				},
				modelFacts: {
					nova: { efforts: [level("high", "High", true)], speed: null },
				},
			} as unknown as HarnessStatus,
		});
		expect(label("effort-chip")).toBe("Reasoning effort: High");
	});

	it("never reorders the agent rail for the agent chosen", async () => {
		const rail = () =>
			[...document.querySelectorAll('[data-testid^="rail-"]')].map((t) =>
				t.getAttribute("data-testid"),
			);
		const order = [
			"rail-starred",
			"rail-claude-code",
			"rail-codex",
			"rail-add-agent",
		];
		await draw();
		await press("agent-picker");
		expect(rail()).toEqual(order);
		await press("agent-picker");
		await draw({ harness: codex });
		await press("agent-picker");
		expect(rail()).toEqual(order);
	});

	it("draws every face of the agent rail at one size, icons and logos alike", async () => {
		await draw();
		await press("agent-picker");
		const sizes = ["starred", "claude-code", "codex", "add-agent"].map((id) => {
			const face = q(`rail-${id}`)?.querySelector("svg, [data-brand]");
			return [id, face?.getAttribute("class")?.match(/\bsize-[\d.]+/)?.[0]];
		});
		expect(sizes).toEqual([
			["starred", "size-3.5"],
			["claude-code", "size-3.5"],
			["codex", "size-3.5"],
			["add-agent", "size-3.5"],
		]);
	});
});

describe("a list that did not load", () => {
	const row = (id: string) =>
		q(id)?.closest<HTMLElement>("[cmdk-item]") ?? q(id);

	it("says the agents did not load, keeps the last model's name, and asks again on a press", async () => {
		localStorage.setItem(
			"pl.modelChip",
			JSON.stringify({ last: { agent: "claude-code", name: "Nova" } }),
		);
		h.failed = true;
		await draw({ harness: undefined, model: "", known: "default" });
		expect(q("agent-picker")?.getAttribute("aria-label")).toBe("Model: Nova");
		await press("agent-picker");
		expect(row("agents-reload")?.textContent).toBe(
			"Agents did not load. Retry",
		);
		await act(async () => row("agents-reload")?.click());
		expect(h.reload).toHaveBeenCalledTimes(1);
		localStorage.clear();
	});

	const bare = {
		...codex,
		checked: null,
		models: { source: "harness", asOf: "", entries: [] },
	} as unknown as HarnessStatus;

	it.each([
		[
			"the check itself failed",
			bare,
			{
				isError: true,
				error: new Error("Codex did not start"),
				variables: { id: "codex" },
			},
			"Codex did not start",
		],
		[
			"the agent answered with no list",
			{ ...bare, checked: { outcome: "failed", detail: "exited at once" } },
			{},
			"Codex: exited at once",
		],
	])(
		"List its models says it failed and why, and can be tried again, when %s",
		async (_n, agent, check, why) => {
			h.harnesses = [claude, agent];
			h.check = check;
			await draw({ harness: agent as HarnessStatus, model: "" });
			await press("agent-picker");
			expect(row("model-pending")?.textContent).toContain(
				"Last try failed. Retry",
			);
			expect(
				row("model-pending")?.querySelector(`[aria-label="${why}"]`)?.tagName,
			).toBe("svg");
			await act(async () => row("model-pending")?.click());
			expect(h.list.mock.calls).toEqual([[{ id: "codex" }]]);
		},
	);

	it("still reads List its models for an agent whose check another one failed", async () => {
		h.harnesses = [claude, bare];
		h.check = {
			isError: true,
			error: new Error("Claude Code did not start"),
			variables: { id: "claude-code" },
		};
		await draw({ harness: bare, model: "" });
		await press("agent-picker");
		expect(row("model-pending")?.textContent).toBe("List its models");
	});
});

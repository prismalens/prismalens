// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, Schedule } from "@prismalens/wire";
import { act, type ReactNode } from "react";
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
import { loadEditorKit } from "@/components/thread/composer/editor/load-kit";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { aboutOf, nameFrom, ScheduleDialog } from "./ScheduleDialog";

// Each render mounts the whole dialog: well past 5s on a cold macOS runner.
vi.setConfig({ testTimeout: 30_000 });

type Agent = {
	id: string;
	label: string;
	localDefault?: AgentInstance["localDefault"];
};
let agents: {
	harnesses: Agent[];
	instances?: AgentInstance[];
	effective: Agent | undefined;
	model: string;
	unread?: boolean;
};
let reposFailure: RepositoriesFailure | null = null;
const create = vi.fn();
const update = vi.fn();
const PROJECT = "22222222-2222-4222-8222-222222222222";
const FOLDER = "33333333-3333-4333-8333-333333333333";

vi.mock("@/components/agent/AgentPicker", async () => ({
	useAgentChoice: () => ({ axes: { accessLevels: {} }, ...agents }),
	defaultAccessOf: (await import("@/components/agent/agent-choice"))
		.defaultAccessOf,
}));
vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: ({
		harness,
		model,
		onPick,
		level,
		onLevel,
	}: {
		harness?: Agent;
		model: string;
		onPick: (agent: Agent, model: string) => void;
		level: string;
		onLevel: (level: string) => void;
	}) => (
		<>
			<button
				type="button"
				data-testid="chip"
				onClick={() => onPick(harness?.id === claude.id ? codex : claude, "")}
			>
				{`${harness?.id ?? "none"}:${model}`}
			</button>
			<button
				type="button"
				data-testid="pick-claude-sonnet"
				onClick={() => onPick(claude, "sonnet")}
			>
				Claude Sonnet
			</button>
			<span data-testid="access-chip">{level}</span>
			{["supervised", "auto-edits", "auto", "full-access"].map((l) => (
				<button
					key={l}
					type="button"
					data-testid={`level-${l}`}
					onClick={() => onLevel(l)}
				/>
			))}
		</>
	),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data: {
			data: [
				{
					id: PROJECT,
					fullName: "acme/shop",
					sourceKind: "url",
					url: "https://x/shop.git",
					plain: false,
				},
				{
					id: FOLDER,
					fullName: "notes",
					sourceKind: "folder",
					url: "/notes",
					plain: true,
				},
			],
		},
		isLoading: false,
		isPending: false,
		failure: reposFailure,
		settled: true,
	});
	return {
		useRepositories,
		useAllRepositories: useRepositories,
	};
});
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useCreateSchedule: () => ({ mutateAsync: create, isPending: false }),
	useUpdateSchedule: () => ({ mutateAsync: update, isPending: false }),
	useSchedulePreview: () => ({ data: undefined }),
}));
// The saved toast's Open navigates (5f6a43ee6, the schedule says where it went).
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => () => {},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const claude: Agent = { id: "claude-code", label: "Claude Code" };
const codex: Agent = { id: "codex", label: "Codex" };
const source = {
	id: "s1",
	name: "Morning check",
	repositoryId: PROJECT,
	brief: "Look at the pool",
	recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
	harness: "claude-code",
	model: "opus",
	effort: "high",
	accessLevel: null,
	alwaysAllow: [],
	missedPolicy: "skip",
	catchUpMinutes: 90,
} as unknown as Schedule;

for (const [k, v] of Object.entries({
	hasPointerCapture: (): boolean => false,
	setPointerCapture: (): void => undefined,
	releasePointerCapture: (): void => undefined,
	scrollIntoView: (): void => undefined,
})) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

let root: Root;
const render = (props: Partial<Parameters<typeof ScheduleDialog>[0]> = {}) =>
	act(async () => {
		root.render(
			<ScheduleDialog open onOpenChange={() => {}} canSetHostZone {...props} />,
		);
		await new Promise((r) => setTimeout(r, 0));
	});
const chip = () => document.querySelector("[data-testid=chip]")?.textContent;
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const send = () =>
	act(async () =>
		(
			document.querySelector(
				'[aria-label="Create schedule"]',
			) as HTMLButtonElement
		)?.click(),
	);
const save = () =>
	act(async () =>
		document.querySelector<HTMLButtonElement>('[aria-label="Save"]')?.click(),
	);
async function typeIn(el: Element | null, text: string) {
	if (!el) throw new Error("No composer input to type into");
	const editor = (
		el as HTMLElement & { editor?: import("@tiptap/core").Editor }
	).editor;
	if (editor) {
		await act(async () => {
			editor.commands.insertContent(text);
		});
		return;
	}
	await act(async () => {
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, text);
		el?.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

beforeEach(() => {
	agents = { harnesses: [claude], effective: undefined, model: "" };
	reposFailure = null;
	create.mockReset().mockResolvedValue({});
	update.mockReset().mockResolvedValue({});
	root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
	act(() => root.unmount());
	document.body.innerHTML = "";
});

// The editor's code loads after the box paints (#1101 category 12); these tests start with it loaded.
beforeAll(() => loadEditorKit());

describe("ScheduleDialog (#979)", () => {
	it("a new schedule takes the default agent when it arrives after the dialog opened", async () => {
		await render();
		expect(chip()).toBe("none:");

		agents = { ...agents, effective: claude, model: "sonnet" };
		await render();

		expect(chip()).toBe("claude-code:sonnet");
	});

	it("a late default never overwrites the agent of a duplicated schedule", async () => {
		agents = {
			harnesses: [claude, { id: "codex", label: "Codex" }],
			effective: undefined,
			model: "",
		};
		await render({
			copyOf: { ...source, harness: "codex", model: null } as Schedule,
		});

		agents = { ...agents, effective: claude, model: "sonnet" };
		await render({
			copyOf: { ...source, harness: "codex", model: null } as Schedule,
		});

		expect(chip()).toBe("codex:");
	});

	it("a seeded schedule keeps its own agent default (model null) when the default agent is already loaded", async () => {
		agents = {
			harnesses: [claude, { id: "codex", label: "Codex" }],
			effective: claude,
			model: "sonnet",
		};
		await render({
			copyOf: { ...source, harness: "codex", model: null } as Schedule,
		});
		expect(chip()).toBe("codex:");
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "codex", model: null }),
		);
	});

	it("the Run once help names the schedule's own catch-up window, 6 hours for a new one", async () => {
		await render();
		expect(document.body.textContent).toContain("back within 6 hours.");

		await render({ copyOf: source });
		expect(document.body.textContent).toContain("back within 1 h 30 min.");

		await render({ copyOf: { ...source, catchUpMinutes: 45 } as Schedule });
		expect(document.body.textContent).toContain("back within 45 minutes.");

		await render({ copyOf: { ...source, catchUpMinutes: 60 } as Schedule });
		expect(document.body.textContent).toContain("back within 1 hour.");
	});

	it.each(["supervised", "auto-edits", "auto", "full-access"])(
		"saves the picked level %s and shows it",
		async (level) => {
			await render({ copyOf: source });
			await act(async () =>
				(q(`level-${level}`) as HTMLButtonElement | null)?.click(),
			);
			expect(q("access-chip")?.textContent).toBe(level);
			await send();
			expect(create).toHaveBeenCalledWith(
				expect.objectContaining({ accessLevel: level }),
			);
		},
	);

	const noFile: Agent = {
		...claude,
		localDefault: {
			permission: { level: null, unread: true },
		} as Agent["localDefault"],
	};
	it.each([
		["the settings can't be read", { harnesses: [claude], unread: true }],
		["the agent's own file can't be read", { harnesses: [noFile] }],
	])(
		"while %s, shows no level and saves only once one is picked",
		async (_why, over) => {
			agents = { ...agents, ...over };
			await render({ copyOf: { ...source, accessLevel: null } as Schedule });
			expect(q("access-chip")?.textContent).toBe("");
			expect(document.body.textContent).toContain("Pick a permission level");
			await send();
			expect(create).not.toHaveBeenCalled();

			await act(async () =>
				(q("level-auto") as HTMLButtonElement | null)?.click(),
			);
			await send();
			expect(create.mock.calls.map(([s]) => s.accessLevel)).toEqual(["auto"]);
		},
	);

	it("an edit keeps and saves the stored level while the settings can't be read", async () => {
		agents = { ...agents, unread: true };
		await render({
			editing: { ...source, accessLevel: "full-access" } as Schedule,
		});
		expect(q("access-chip")?.textContent).toBe("full-access");
		await save();
		expect(update.mock.calls.map(([u]) => u.schedule.accessLevel)).toEqual([
			"full-access",
		]);
	});

	it("Duplicate keeps the source's Fast, and a schedule with no speed picked saves null", async () => {
		await render({ copyOf: { ...source, fast: true } as Schedule });
		await send();
		expect(create).toHaveBeenLastCalledWith(
			expect.objectContaining({ harness: "claude-code", fast: true }),
		);
		act(() => root.unmount());
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await render({ copyOf: source });
		await send();
		expect(create).toHaveBeenLastCalledWith(
			expect.objectContaining({ harness: "claude-code", fast: null }),
		);
	});

	it("an edit and a copy keep a saved Fast while no agent status is in", async () => {
		agents = { harnesses: [], effective: undefined, model: "" };
		const fast = { ...source, fast: true } as Schedule;
		await render({ copyOf: fast });
		await send();
		expect(create.mock.calls.map(([s]) => s.fast)).toEqual([true]);
		act(() => root.unmount());
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await render({ editing: fast });
		await save();
		expect(update.mock.calls.map(([u]) => u.schedule.fast)).toEqual([true]);
	});

	it("an unrelated edit keeps a saved Fast on a model that has none now", async () => {
		agents = {
			...agents,
			harnesses: [
				{
					...claude,
					modelFacts: { opus: { efforts: null, fast: null } },
				} as Agent,
			],
		};
		await render({ editing: { ...source, fast: true } as Schedule });
		await save();
		expect(update.mock.calls.map(([u]) => u.schedule.fast)).toEqual([true]);
	});

	it("Duplicate keeps the source's effort, catch-up window and subject", async () => {
		await render({
			copyOf: { ...source } as Schedule,
		});
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "Morning check (copy)",
				effort: "high",
				catchUpMinutes: 90,
				repositoryId: PROJECT,
			}),
		);
	});
});

describe("a schedule is a saved composer (#1020)", () => {
	it("puts the subject above the box, the agent chips inside it, and no attach", async () => {
		await render();
		const box = q("composer-input")?.closest("form");
		expect(box?.contains(q("chip"))).toBe(true);
		expect(box?.contains(q("access-chip"))).toBe(true);
		expect(q("access-chip")?.textContent).toBe("supervised");
		expect(box?.contains(q("schedule-subject"))).toBe(false);
		expect(q("composer-attach")).toBeNull();
	});

	it("saves a schedule with no code as a chat at your default access", async () => {
		agents = { ...agents, effective: claude, model: "sonnet" };
		await render();
		await typeIn(document.getElementById("sch-name"), "Weekly summary");
		await typeIn(q("composer-input"), "Summarise the week");
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "Weekly summary",
				brief: "Summarise the week",
				repositoryId: null,
				accessLevel: null,
			}),
		);
	});

	it("starts from New thread's box for Repeat…, on its project", async () => {
		agents = { ...agents, effective: claude, model: "sonnet" };
		await render({
			prefill: {
				brief: "Run the tests\nand say what broke",
				subject: { kind: "project", repositoryId: PROJECT },
				accessLevel: "supervised",
			},
		});
		expect(
			(document.getElementById("sch-name") as HTMLInputElement).value,
		).toBe("Run the tests");
		expect(q("access-chip")?.textContent).toBe("supervised");
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryId: PROJECT,
				accessLevel: "supervised",
			}),
		);
	});

	it("saves a schedule on a Folder project", async () => {
		agents = { ...agents, effective: claude, model: "sonnet" };
		await render({
			prefill: {
				brief: "Tidy notes",
				subject: { kind: "project", repositoryId: FOLDER },
			},
		});
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ repositoryId: FOLDER }),
		);
	});

	it("never saves a copied schedule that uses Cursor (legacy), and says its terms bar automated use", async () => {
		const cursor: Agent = { id: "cursor", label: "Cursor" };
		agents = {
			harnesses: [claude, cursor],
			effective: claude,
			model: "sonnet",
		};
		await render({
			copyOf: { ...source, harness: "cursor", model: null } as Schedule,
		});
		expect(chip()).toBe("cursor:");
		await send();
		expect(create).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain(
			"Cursor's terms don't allow automated use. Grok Build does.",
		);
	});

	it("shows Couldn't load every project. with Retry when the project list has a partial failure", async () => {
		const retry = vi.fn();
		reposFailure = { error: new Error("page 2 failed"), partial: true, retry };
		await render();
		const problem = q("state-problem");
		expect(problem?.textContent).toBe("Couldn't load every project.Retry");
		await act(async () => problem?.querySelector("button")?.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});

	it("reads the subject and names a schedule from its first line", () => {
		expect(aboutOf({ repositoryId: PROJECT })).toBe(`project:${PROJECT}`);
		expect(aboutOf({})).toBe("none");
		expect(nameFrom("x".repeat(80))).toHaveLength(60);
	});
});

describe("schedule sign-in choice (#1398)", () => {
	const instance: AgentInstance = {
		id: "claude-work",
		harness: "claude-code",
		label: "Work",
		home: "/instances/claude-work/home",
		createdAt: "2026-01-01T00:00:00Z",
		endpoint: null,
		checked: null,
		localDefault: { permission: null },
	};
	beforeEach(async () => {
		agents = {
			harnesses: [claude, codex],
			effective: claude,
			model: "",
			instances: [instance],
		};
		pickerList.prime(await import("@/components/kit/PickerList"));
	});
	const click = (id: string) =>
		act(async () => {
			const el = q(id) as HTMLElement | null;
			if (!el) throw new Error("Missing test element: " + id);
			el.click();
		});
	const pick = async (option: string) => {
		await click("schedule-instance");
		await click("schedule-instance-" + option);
	};

	it.each([
		{ option: "claude-work", label: "Work", agentInstance: "claude-work" },
		{ option: "own", label: "Your own login", agentInstance: null },
	])(
		"saves $label as the schedule's sign-in choice",
		async ({ option, label, agentInstance }) => {
			await render({ copyOf: source });
			await pick("claude-work");
			await pick(option);
			expect(q("schedule-instance")?.textContent).toBe(label);
			await send();
			expect(
				create.mock.calls.map(([input]) => [
					input.harness,
					input.agentInstance,
				]),
			).toEqual([["claude-code", agentInstance]]);
		},
	);

	it("shows the default access of the sign-in picked, not of the agent's own login", async () => {
		agents = {
			...agents,
			harnesses: [
				{ ...claude, localDefault: { permission: { level: "auto" } } },
				codex,
			],
			instances: [
				{ ...instance, localDefault: { permission: { level: "auto-edits" } } },
			],
		} as typeof agents;
		await render({ copyOf: source });
		expect(q("access-chip")?.textContent).toBe("auto");
		await pick("claude-work");
		expect(q("access-chip")?.textContent).toBe("auto-edits");
	});

	it("hides the sign-in picker for an agent with no instances and clears the picked instance when switching back", async () => {
		await render({ copyOf: source });
		await pick("claude-work");
		expect(q("schedule-instance")?.textContent).toBe("Work");

		await click("chip");
		expect(chip()).toBe("codex:");
		expect(q("schedule-instance")).toBeNull();

		await click("chip");
		expect(chip()).toBe("claude-code:");
		expect(q("schedule-instance")?.textContent).toBe("Your own login");
	});

	it("opens a new schedule prefilled with Work selected and saves that instance", async () => {
		await render({
			prefill: {
				brief: "Run the checks",
				subject: { kind: "none" },
				harness: "claude-code",
				agentInstance: instance.id,
			},
		});
		expect(q("schedule-instance")?.textContent).toBe("Work");
		await send();
		expect(
			create.mock.calls.map(([input]) => [input.harness, input.agentInstance]),
		).toEqual([["claude-code", "claude-work"]]);
	});

	it("keeps Work selected and saves it with the new model after a same-agent model pick", async () => {
		await render({ copyOf: source });
		await pick("claude-work");
		await click("pick-claude-sonnet");
		expect(q("schedule-instance")?.textContent).toBe("Work");
		await send();
		expect(
			create.mock.calls.map(([input]) => [
				input.harness,
				input.model,
				input.agentInstance,
			]),
		).toEqual([["claude-code", "sonnet", "claude-work"]]);
	});

	it("seeds the sign-in picker from the schedule being edited and preserves that choice on save", async () => {
		await render({
			editing: { ...source, agentInstance: instance.id, revision: 4 },
		});
		expect(q("schedule-instance")?.textContent).toBe("Work");
		await act(async () =>
			(
				document.querySelector('button[aria-label="Save"]') as HTMLButtonElement
			)?.click(),
		);
		expect(
			update.mock.calls.map(([input]) => [
				input.id,
				input.revision,
				input.schedule.harness,
				input.schedule.agentInstance,
			]),
		).toEqual([["s1", 4, "claude-code", "claude-work"]]);
	});
});

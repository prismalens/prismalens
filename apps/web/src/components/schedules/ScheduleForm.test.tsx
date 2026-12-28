// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AgentInstance,
	CronJob,
	Schedule,
	ThreadRow,
} from "@prismalens/wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
	Toast,
	ToastAction,
	ToastProvider,
	ToastViewport,
} from "@/components/ui/toast";
import { ToastActionPart } from "@/components/ui/toast-action";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { waitForUi } from "@/test/wait-for-ui";
import { nameFrom } from "./NameField";
import { ScheduleForm, type ScheduleFormProps } from "./ScheduleForm";

// Each render mounts the whole dialog: well past 5s on a cold macOS runner.
vi.setConfig({ testTimeout: 30_000 });

type Agent = { id: string; label: string };
let agents: {
	harnesses: Agent[];
	instances?: AgentInstance[];
	effective: Agent | undefined;
	model: string;
};
let reposFailure: RepositoriesFailure | null = null;
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();
const enable = vi.fn();
const createCron = vi.fn();
const updateCron = vi.fn();
const updateOwn = vi.fn();
const moveOwn = vi.fn();
const removeOwn = vi.fn();
const deleteCron = vi.fn();
const notices = vi.fn();
const navigate = vi.fn();
type Preview = { next: string[]; error: string | null; dstNote: string | null };
let preview: Preview | undefined;
let feed: {
	rows: ThreadRow[];
	isPending: boolean;
	isError: boolean;
	refetch: () => void;
};
let searched: (string | undefined)[] = [];
const PROJECT = "22222222-2222-4222-8222-222222222222";
const FOLDER = "33333333-3333-4333-8333-333333333333";

/** Set, a run's level is worked out as the app does it; unset, it is always Supervised. */
const access = vi.hoisted(() => ({ real: false }));
vi.mock("@/components/agent/AgentPicker", async () => {
	const { defaultAccessOf } = await import("@/components/agent/agent-choice");
	return {
		useAgentChoice: () => ({ axes: { accessLevels: {} }, ...agents }),
		defaultAccessOf: (...args: Parameters<typeof defaultAccessOf>) =>
			access.real
				? defaultAccessOf(...args)
				: { level: { level: "supervised", from: "prismalens" } },
	};
});
vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: ({
		harness,
		model,
		onPick,
		level,
		onLevel,
		locked,
		permissionLocked,
	}: {
		harness?: Agent;
		model: string;
		onPick: (agent: Agent, model: string) => void;
		level: string;
		onLevel: (level: string) => void;
		locked?: string | null;
		permissionLocked?: string;
	}) => (
		<>
			<span data-testid="agent-locked">{locked ?? ""}</span>
			<span data-testid="access-locked">{permissionLocked ?? ""}</span>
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
	useDeleteSchedule: () => ({ mutateAsync: remove, isPending: false }),
	useSetScheduleEnabled: () => ({ mutateAsync: enable, isPending: false }),
	useSchedulePreview: (asked: unknown) => ({
		data: asked ? preview : undefined,
		isPlaceholderData: false,
	}),
}));
vi.mock("@/lib/api/hooks/use-scheduled-orpc", () => ({
	useThreadSchedules: () => ({
		create: { mutateAsync: createCron },
		update: { mutateAsync: updateCron },
		remove: { mutateAsync: deleteCron },
		updateOwn: { mutateAsync: updateOwn },
		move: { mutateAsync: moveOwn },
		removeOwn: { mutateAsync: removeOwn },
	}),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useFeedRow: (id: string | null) => feed.rows.find((t) => t.id === id),
	useThreadFeed: (input: { search?: string }) => {
		searched.push(input.search);
		const threads = feed.rows.filter((t) =>
			(t.title ?? "").includes(input.search ?? ""),
		);
		return {
			data: feed.isPending ? undefined : { pages: [{ units: [{ threads }] }] },
			isPending: feed.isPending,
			isError: feed.isError,
			isFetching: false,
			isFetchingNextPage: false,
			hasNextPage: false,
			fetchNextPage: () => {},
			refetch: feed.refetch,
		};
	},
	useThreadAskState: () => ({
		statusFor: (_id: string, info: unknown) => info,
	}),
}));
/** Set, the editor's code never lands and the box stays the plain field. */
const standIn = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/thread/composer/editor/load-kit", async (original) => {
	const real =
		await original<
			typeof import("@/components/thread/composer/editor/load-kit")
		>();
	return {
		...real,
		isEditorKitLoaded: () => !standIn.on && real.isEditorKitLoaded(),
		loadEditorKit: () =>
			standIn.on ? new Promise<never>(() => {}) : real.loadEditorKit(),
	};
});
vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => false,
}));
vi.mock("@/lib/feedback", async (original) => ({
	...(await original<typeof import("@/lib/feedback")>()),
	notice: (n: unknown) => notices(n),
}));
// The saved toast's Open navigates (5f6a43ee6, the schedule says where it went).
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => navigate,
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
let client: QueryClient;
const render = (props: Partial<ScheduleFormProps> = {}) =>
	act(async () => {
		root.render(
			<QueryClientProvider client={client}>
				<ScheduleForm open onOpenChange={() => {}} {...props} />
			</QueryClientProvider>,
		);
		await new Promise((r) => setTimeout(r, 0));
	});
const remount = () => {
	act(() => root.unmount());
	document.body.innerHTML = "";
	root = createRoot(document.body.appendChild(document.createElement("div")));
};
/** Past the 300 ms the times rest for before the server is asked. */
const rest = (ms = 350) =>
	act(async () => new Promise((r) => setTimeout(r, ms)));
const chip = () => document.querySelector("[data-testid=chip]")?.textContent;
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const send = () =>
	act(async () =>
		document
			.querySelector<HTMLButtonElement>('[data-testid="schedule-form-submit"]')
			?.click(),
	);
const save = send;
async function typeIn(el: Element | null, text: string) {
	if (!el) throw new Error("No composer input to type into");
	const editor = (
		el as HTMLElement & { editor?: import("@tiptap/core").Editor }
	).editor;
	if (editor) {
		await act(async () => {
			editor.commands.focus("end");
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

const row = (over: Partial<ThreadRow> = {}) =>
	({
		id: "t1",
		title: "Fix the pool",
		status: "completed",
		harness: "codex",
		model: "gpt-5",
		effort: null,
		fast: null,
		accessLevel: "supervised",
		repositoryId: PROJECT,
		projectName: "acme/shop",
		lastActivityAt: "2026-01-02T00:00:00.000Z",
		...over,
	}) as unknown as ThreadRow;
const job = (over: Partial<CronJob> = {}) =>
	({
		id: "job-1",
		name: "Ping",
		schedule: "0 9 * * *",
		recurrence: { type: "cron", expr: "0 9 * * *", timezone: "UTC" },
		prompt: "Ping the thread",
		missedPolicy: "skip",
		skipIfBusy: true,
		paused: null,
		...over,
	}) as unknown as CronJob;

beforeEach(() => {
	access.real = false;
	client = new QueryClient();
	preview = undefined;
	feed = { rows: [row()], isPending: false, isError: false, refetch: vi.fn() };
	searched = [];
	remove.mockReset().mockResolvedValue({});
	enable.mockReset().mockResolvedValue({});
	createCron.mockReset().mockResolvedValue({ id: "job-new" });
	updateCron.mockReset().mockResolvedValue({});
	updateOwn.mockReset().mockResolvedValue({});
	moveOwn.mockReset().mockResolvedValue({});
	removeOwn.mockReset().mockResolvedValue({});
	deleteCron.mockReset().mockResolvedValue({});
	notices.mockReset();
	navigate.mockReset();
	agents = { harnesses: [claude], effective: undefined, model: "" };
	reposFailure = null;
	create.mockReset().mockResolvedValue({ id: "s-new" });
	update.mockReset().mockResolvedValue({});
	root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
	act(() => root.unmount());
	document.body.innerHTML = "";
});

// The editor's code loads after the box paints (#1101 category 12); these tests start with it loaded.
beforeAll(() => loadEditorKit(), 30_000);

describe("ScheduleForm (#979)", () => {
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

	it("Duplicate keeps the source's effort, catch-up window, subject", async () => {
		await render({
			copyOf: source,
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
	it("puts the project above the box, the agent chips inside it, and no attach or Send", async () => {
		agents = { ...agents, effective: claude };
		await render();
		const box = q("composer-input")?.closest("[data-slot=input-group]");
		expect(box?.contains(q("chip"))).toBe(true);
		expect(box?.contains(q("access-chip"))).toBe(true);
		expect(q("access-chip")?.textContent).toBe("supervised");
		expect(q("schedule-project")?.textContent).toBe("No project");
		expect(q("composer-attach")).toBeNull();
		expect(q("composer-send")).toBeNull();
		expect(q("agent-locked")?.textContent).toBe("");
		expect(document.body.textContent).not.toContain("When it asks");
	});

	it("has the message box in its own form, not in one inside it", async () => {
		await render();
		expect(q("composer-input")?.closest("form")).toBe(
			q("schedule-name")?.closest("form"),
		);
		expect(document.querySelectorAll("form")).toHaveLength(1);
	});

	it("saves a schedule about no project, with the level left to the server and no When it asks", async () => {
		agents = { ...agents, effective: claude, model: "sonnet" };
		await render();
		await typeIn(q("schedule-name"), "Weekly summary");
		await typeIn(q("composer-input"), "Summarise the week");
		await send();
		expect(create.mock.calls.map(([s]) => s)).toEqual([
			expect.objectContaining({
				name: "Weekly summary",
				brief: "Summarise the week",
				repositoryId: null,
				missedPolicy: "run_once",
				catchUpMinutes: 360,
				accessLevel: null,
			}),
		]);
		expect(createCron).not.toHaveBeenCalled();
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
		expect((q("schedule-name") as HTMLInputElement).value).toBe(
			"Run the tests",
		);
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

	it("names a schedule from its first line, cut at 80", () => {
		expect(nameFrom("Run the tests\nthen report")).toBe("Run the tests");
		expect(nameFrom("x".repeat(80))).toBe("x".repeat(80));
		expect(nameFrom("x".repeat(81))).toBe(`${"x".repeat(79)}…`);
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

	it("shows the default access of the sign-in picked, not of the agent's own login", async () => {
		access.real = true;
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
		await waitForUi(() => expect(q("access-chip")?.textContent).toBe("auto"));
		await pick("claude-work");
		await waitForUi(() =>
			expect(q("access-chip")?.textContent).toBe("auto-edits"),
		);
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
		await save();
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

const click = async (id: string) => {
	const el = q(id) as HTMLElement | null;
	if (!el) throw new Error(`Missing test element: ${id}`);
	await act(async () => el.click());
};
const press = async (el: Element | null | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => (el as HTMLElement).click());
	await rest(20);
};
const button = (name: string) =>
	Array.from(document.querySelectorAll("button")).find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
	);
const input = (label: string) =>
	document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const boxFault = () => q("schedule-box-fault")?.textContent;
const whenLine = () => q("schedule-next")?.textContent;
const boxText = () => q("composer-input")?.textContent;
const key = (el: Element | null | undefined, init: KeyboardEventInit) =>
	act(async () => {
		if (!el) throw new Error("nothing to type into");
		el.dispatchEvent(
			new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	});
/** Opens a select by its keyboard and picks the option with these words. */
const choose = async (label: string, option: string) => {
	await key(document.querySelector(`[aria-label="${label}"]`), {
		key: "Enter",
	});
	await rest(20);
	const found = Array.from(document.querySelectorAll("[role=option]")).find(
		(o) => o.textContent === option,
	);
	await key(found, { key: "Enter" });
	await rest(20);
};
const ready = () => {
	agents = { ...agents, effective: claude, model: "sonnet" };
};
const brief = { brief: "Check it", subject: { kind: "none" } } as const;
const onThread = (over: Partial<CronJob> = {}) => ({
	threadId: "t1",
	job: job(over),
});
const interval = {
	type: "interval",
	everyMinutes: 45,
	anchorAt: "2020-03-01T03:17:00.000Z",
} as const;

describe("where it is sent", () => {
	it("an existing thread shows its own agent, model, permission and project, locked", async () => {
		agents = { ...agents, harnesses: [claude, codex], effective: claude };
		await render({ threadId: "t1" });
		expect(q("schedule-thread")?.textContent).toBe("Fix the pool");
		expect(chip()).toBe("codex:gpt-5");
		expect(q("access-chip")?.textContent).toBe("supervised");
		const own = "The thread's own. Change it in the thread.";
		expect(q("agent-locked")?.textContent).toBe(own);
		expect(q("access-locked")?.textContent).toBe(own);
		expect(q("schedule-project")).toBeNull();
		expect(document.body.textContent).toContain("shop");
	});

	it("creates on the picked thread with the message, name, busy and missed choices", async () => {
		await render({ threadId: "t1" });
		await typeIn(q("composer-input"), "Ping the pool");
		await click("schedule-late");
		await click("schedule-choice-skip");
		const radios = document.querySelectorAll<HTMLElement>(
			'[data-testid="schedule-choice-skip"]',
		);
		expect(radios).toHaveLength(2);
		await act(async () => radios[1]?.click());
		await send();
		expect(createCron.mock.calls.map(([c]) => c)).toEqual([
			{
				id: "t1",
				recurrence: expect.objectContaining({
					type: "cron",
					expr: "0 9 * * 1-5",
				}),
				prompt: "Ping the pool",
				name: "Ping the pool",
				skipIfBusy: true,
				missedPolicy: "skip",
			},
		]);
		expect(create).not.toHaveBeenCalled();
		expect(updateCron).not.toHaveBeenCalled();
	});

	it("offers the busy choice only for an existing thread", async () => {
		ready();
		await render();
		await click("schedule-late");
		expect(document.body.textContent).toContain("PrismaLens was off");
		expect(document.body.textContent).not.toContain("The thread is busy");
		await click("schedule-choice-thread");
		expect(document.body.textContent).toContain("The thread is busy");
	});

	it("edits a thread's schedule without sending untouched times", async () => {
		await render({ editingThread: onThread() });
		await typeIn(q("composer-input"), " now");
		await save();
		expect(updateCron.mock.calls.map(([c]) => c)).toEqual([
			{
				id: "t1",
				jobId: "job-1",
				prompt: "Ping the thread now",
				name: "Ping",
				skipIfBusy: true,
				missedPolicy: "skip",
			},
		]);
		expect(createCron).not.toHaveBeenCalled();
		expect(deleteCron).not.toHaveBeenCalled();
		expect(notices).not.toHaveBeenCalled();
	});

	it("saves a schedule whose thread is gone by its own id, with no thread picked", async () => {
		await render({ editingThread: { threadId: null, job: job() } as never });
		await typeIn(q("composer-input"), " now");
		await save();
		expect(updateOwn.mock.calls.map(([c]) => c)).toEqual([
			{
				jobId: "job-1",
				prompt: "Ping the thread now",
				name: "Ping",
				skipIfBusy: true,
				missedPolicy: "skip",
			},
		]);
		for (const call of [updateCron, createCron, moveOwn, removeOwn])
			expect(call).not.toHaveBeenCalled();
	});

	it("sends a thread schedule's times once they change", async () => {
		await render({ editingThread: onThread() });
		await typeIn(input("Time"), "10:30");
		await save();
		expect(updateCron.mock.calls.map(([c]) => c.recurrence)).toEqual([
			{ type: "cron", expr: "30 10 * * *", timezone: "UTC" },
		]);
	});

	it("sends a new-thread schedule's untouched interval back exactly as stored", async () => {
		await render({
			editing: { ...source, revision: 2, recurrence: interval } as Schedule,
		});
		expect(
			document.querySelector('[aria-label="How often"]')?.textContent,
		).toBe("45 minutes");
		await typeIn(q("composer-input"), " again");
		await save();
		expect(update.mock.calls.map(([u]) => u.schedule.recurrence)).toEqual([
			interval,
		]);
	});

	it("moves a new-thread schedule to a thread: makes it there, keeps it off, deletes the old one", async () => {
		await render({ editing: { ...source, enabled: false } as Schedule });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		expect(createCron.mock.calls.map(([c]) => [c.id, c.prompt])).toEqual([
			["t1", "Look at the pool"],
		]);
		expect(updateCron.mock.calls.map(([c]) => c)).toEqual([
			{ id: "t1", jobId: "job-new", paused: true },
		]);
		expect(remove.mock.calls.map(([c]) => c)).toEqual([{ id: "s1" }]);
		expect(update).not.toHaveBeenCalled();
	});

	it("leaves a moved schedule that was on, on", async () => {
		await render({ editing: { ...source, enabled: true } as Schedule });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		expect(createCron).toHaveBeenCalledTimes(1);
		expect(updateCron).not.toHaveBeenCalled();
		expect(remove).toHaveBeenCalledTimes(1);
	});

	it("moves a paused thread schedule to new threads, off, and removes it from the thread", async () => {
		ready();
		const onMoved = vi.fn();
		await render({
			editingThread: onThread({ paused: "user" as never }),
			onMoved,
		});
		await click("schedule-choice-new");
		await save();
		expect(onMoved.mock.calls).toEqual([["s-new"]]);
		expect(create.mock.calls.map(([c]) => c.brief)).toEqual([
			"Ping the thread",
		]);
		expect(enable.mock.calls.map(([c]) => c)).toEqual([
			{ id: "s-new", enabled: false },
		]);
		expect(deleteCron.mock.calls.map(([c]) => c)).toEqual([
			{ id: "t1", jobId: "job-1" },
		]);
		expect(updateCron).not.toHaveBeenCalled();
	});

	it("moves a schedule to another thread by creating there and deleting on the first", async () => {
		feed.rows = [row(), row({ id: "t2", title: "Other" })];
		const onMoved = vi.fn();
		await render({ editingThread: onThread(), onMoved });
		await click("schedule-thread");
		await press(document.querySelector('[data-value="t2"]'));
		await save();
		expect(onMoved.mock.calls).toEqual([["job-new"]]);
		expect(createCron.mock.calls.map(([c]) => c.id)).toEqual(["t2"]);
		expect(deleteCron.mock.calls.map(([c]) => c)).toEqual([
			{ id: "t1", jobId: "job-1" },
		]);
		expect(updateCron).not.toHaveBeenCalled();
	});

	it("calls onMoved only once the old schedule is removed", async () => {
		let release!: () => void;
		remove.mockReturnValueOnce(
			new Promise<void>((r) => {
				release = r;
			}),
		);
		const onMoved = vi.fn();
		await render({ editing: { ...source, enabled: true }, onMoved });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		expect(remove).toHaveBeenCalledTimes(1);
		expect(onMoved).not.toHaveBeenCalled();
		await act(async () => release());
		expect(onMoved.mock.calls).toEqual([["job-new"]]);
	});

	it.each([
		["that starts new threads", { editing: source }],
		["in the same thread", { editingThread: onThread() }],
	])("an unmoved edit of a schedule %s calls no onMoved", async (_, props) => {
		const onMoved = vi.fn();
		await render({ ...props, onMoved });
		await typeIn(q("composer-input"), " now");
		await save();
		expect(update.mock.calls.length + updateCron.mock.calls.length).toBe(1);
		expect(onMoved).not.toHaveBeenCalled();
	});

	it("after only the delete fails, Save deletes again without creating a second one", async () => {
		remove.mockRejectedValueOnce(new Error("delete refused"));
		const onOpenChange = vi.fn();
		const onMoved = vi.fn();
		await render({
			editing: { ...source, enabled: true },
			onOpenChange,
			onMoved,
		});
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		await rest(20);
		expect(document.body.textContent).toContain("delete refused");
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(onMoved).not.toHaveBeenCalled();
		await save();
		await rest(20);
		expect(onMoved.mock.calls).toEqual([["job-new"]]);
		expect(createCron).toHaveBeenCalledTimes(1);
		expect(remove).toHaveBeenCalledTimes(2);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("after only switching the new one off fails, Save switches it off without creating a second one", async () => {
		updateCron.mockRejectedValueOnce(new Error("pause refused"));
		const onMoved = vi.fn();
		await render({ editing: { ...source, enabled: false }, onMoved });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		await rest(20);
		expect(document.body.textContent).toContain("pause refused");
		expect(remove).not.toHaveBeenCalled();
		await save();
		await rest(20);
		expect(createCron).toHaveBeenCalledTimes(1);
		expect(updateCron.mock.calls.map(([c]) => c)).toEqual([
			{ id: "t1", jobId: "job-new", paused: true },
			{ id: "t1", jobId: "job-new", paused: true },
		]);
		expect(remove.mock.calls.map(([c]) => c)).toEqual([{ id: "s1" }]);
		expect(onMoved.mock.calls).toEqual([["job-new"]]);
	});

	it("after the delete fails and the message changes, Save keeps the changed one alone", async () => {
		remove.mockRejectedValueOnce(new Error("delete refused"));
		createCron
			.mockResolvedValueOnce({ id: "job-first" })
			.mockResolvedValueOnce({ id: "job-second" });
		const onMoved = vi.fn();
		await render({ editing: { ...source, enabled: true }, onMoved });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		await rest(20);
		await typeIn(q("composer-input"), " today");
		await save();
		await rest(20);
		expect(createCron.mock.calls.map(([c]) => c.prompt)).toEqual([
			"Look at the pool",
			"Look at the pool today",
		]);
		expect(deleteCron.mock.calls.map(([c]) => c)).toEqual([
			{ id: "t1", jobId: "job-first" },
		]);
		expect(remove).toHaveBeenCalledTimes(2);
		expect(onMoved.mock.calls).toEqual([["job-second"]]);
	});

	it("an old schedule that is already gone counts as removed", async () => {
		remove.mockRejectedValueOnce(
			Object.assign(new Error("No such schedule."), { code: "NOT_FOUND" }),
		);
		const onMoved = vi.fn();
		await render({ editing: { ...source, enabled: true }, onMoved });
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		await save();
		await rest(20);
		expect(onMoved.mock.calls).toEqual([["job-new"]]);
	});
});

describe("when", () => {
	beforeEach(ready);

	it("offers the six ways, and Once saves the date and time", async () => {
		await render({ prefill: brief });
		await key(document.querySelector('[aria-label="Repeats"]'), {
			key: "Enter",
		});
		await rest(20);
		expect(
			Array.from(document.querySelectorAll("[role=option]")).map(
				(o) => o.textContent,
			),
		).toEqual([
			"Every day",
			"Weekdays",
			"Chosen days",
			"Every few minutes or hours",
			"Once",
			"Cron expression",
		]);
		await press(document.body);
		remount();
		await render({
			prefill: {
				...brief,
				when: {
					preset: "once",
					date: "2031-05-06",
					time: "07:08",
					timezone: "UTC",
				},
			},
		});
		await send();
		expect(create.mock.calls.map(([c]) => c.recurrence)).toEqual([
			{ type: "once", at: "2031-05-06T07:08:00.000Z" },
		]);
	});

	it("saves what is picked in the Repeats list", async () => {
		await render({ prefill: { ...brief, when: { timezone: "UTC" } } });
		await choose("Repeats", "Every day");
		await send();
		expect(create.mock.calls.map(([c]) => c.recurrence)).toEqual([
			{ type: "cron", expr: "0 9 * * *", timezone: "UTC" },
		]);
	});

	it("says the preview's next times under it", async () => {
		preview = {
			next: ["2031-05-06T07:08:00.000Z"],
			error: null,
			dstNote: "Skips one hour",
		};
		await render({ prefill: { ...brief, when: { timezone: "UTC" } } });
		await rest();
		expect(whenLine()).toBe("Next: Tue 6 May 07:08. Skips one hour");
	});

	it("says the server's preview error in the line and saves nothing", async () => {
		preview = { next: [], error: "That never happens.", dstNote: null };
		await render({
			prefill: { ...brief, when: { preset: "cron", cron: "0 0 31 2 *" } },
		});
		await rest();
		await send();
		expect(whenLine()).toBe("That never happens.");
		expect(q("schedule-next")?.className).toContain("text-danger");
		expect(create).not.toHaveBeenCalled();
	});

	it("says a cron expression's fault in plain words, saves nothing and focuses it", async () => {
		await render({
			prefill: { ...brief, when: { preset: "cron", cron: "0 25 * * *" } },
		});
		await send();
		await rest(50);
		expect(whenLine()).toBe("The hour is 25. It goes from 0 to 23.");
		expect(create).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(input("Cron expression"));
	});

	it("says Pick at least one day, saves nothing and focuses the days", async () => {
		await render({
			prefill: { ...brief, when: { preset: "weekly", days: [] } },
		});
		await send();
		await rest(50);
		expect(whenLine()).toBe("Pick at least one day.");
		expect(create).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(button("Monday"));
	});

	it("saves the chosen days", async () => {
		await render({
			prefill: {
				...brief,
				when: { preset: "weekly", days: [3], timezone: "UTC" },
			},
		});
		await press(button("Monday"));
		await send();
		expect(create.mock.calls.map(([c]) => c.recurrence)).toEqual([
			{ type: "cron", expr: "0 9 * * 1,3", timezone: "UTC" },
		]);
	});
});

describe("what is missing and the message", () => {
	it("says the thread and the message are missing, saves nothing, focuses the thread", async () => {
		await render();
		await click("schedule-choice-thread");
		expect(boxFault()).toBe("");
		await send();
		await rest(50);
		expect(boxFault()).toBe(
			"Pick the thread to send it to. Write the message.",
		);
		expect(createCron).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(q("schedule-thread"));
	});

	it("says Write the message, saves nothing and focuses the box", async () => {
		ready();
		await render();
		await send();
		await rest(50);
		expect(boxFault()).toBe("Write the message.");
		expect(create).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(q("composer-input"));
	});

	it("saves a message of 10,000 characters whole", async () => {
		ready();
		await render({ prefill: { ...brief, brief: "x".repeat(10_000) } });
		expect(boxFault()).toBe("");
		await send();
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ brief: "x".repeat(10_000) }),
		);
	});

	it("disables Create with the reason for an agent barred from automatic runs, new threads only", async () => {
		agents = {
			harnesses: [{ id: "cursor", label: "Cursor" }],
			effective: { id: "cursor", label: "Cursor" },
			model: "",
		};
		await render({ prefill: brief });
		const submit = () => q("schedule-form-submit") as HTMLButtonElement;
		expect(submit().disabled).toBe(true);
		expect(boxFault()).toBe(
			"Cursor's terms don't allow automated use. Grok Build does.",
		);
		await click("schedule-choice-thread");
		expect(submit().disabled).toBe(false);
		expect(boxFault()).toBe("");
	});

	it("fills the name from the first line until one is typed, and uses the line for an emptied one", async () => {
		ready();
		await render();
		const name = () => (q("schedule-name") as HTMLInputElement).value;
		await typeIn(q("composer-input"), "Check the pool");
		expect(name()).toBe("Check the pool");
		await typeIn(q("schedule-name"), "Mine");
		await typeIn(q("composer-input"), " daily");
		expect(name()).toBe("Mine");
		await typeIn(q("schedule-name"), "");
		expect(name()).toBe("");
		await send();
		expect(create.mock.calls.map(([c]) => c.name)).toEqual([
			"Check the pool daily",
		]);
	});

	it("Enter in the editor makes a new line and Ctrl or Cmd+Enter saves", async () => {
		ready();
		await render({ prefill: brief });
		const box = () => q("composer-input") as HTMLElement;
		const lines = () => box().querySelectorAll("br:not([class])").length;
		const before = lines();
		await key(box(), { key: "Enter" });
		expect(create).not.toHaveBeenCalled();
		expect(lines()).toBe(before + 1);
		await key(box(), { key: "Enter", ctrlKey: true });
		await key(box(), { key: "Enter", metaKey: true });
		expect(create.mock.calls.map(([c]) => c.brief)).toEqual([
			"Check it",
			"Check it",
		]);
	});
});

describe("the plain box before the editor lands", () => {
	beforeEach(() => {
		ready();
		standIn.on = true;
	});
	afterEach(() => {
		standIn.on = false;
	});
	const field = () => q("composer-stand-in");
	const enter = async (init: KeyboardEventInit) => {
		const event = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
			...init,
		});
		await act(async () => void field()?.dispatchEvent(event));
		return event;
	};

	it("leaves Enter to make a new line and saves nothing", async () => {
		await render({ prefill: brief });
		expect(field()).not.toBeNull();
		expect((await enter({})).defaultPrevented).toBe(false);
		expect(create).not.toHaveBeenCalled();
	});

	it.each([
		["Win32", "ctrlKey"],
		["MacIntel", "metaKey"],
	])("on %s saves on Enter with %s", async (platform, mod) => {
		vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
		await render({ prefill: brief });
		expect(field()).not.toBeNull();
		await enter({ [mod]: true });
		expect(create.mock.calls.map(([c]) => c.brief)).toEqual(["Check it"]);
		vi.restoreAllMocks();
	});
});

describe("saving, closing and notices", () => {
	beforeEach(ready);

	it("shows a failed save in the form and keeps what was typed", async () => {
		create.mockRejectedValueOnce(new Error("The host refused this"));
		const onOpenChange = vi.fn();
		await render({ onOpenChange });
		await typeIn(q("composer-input"), "Keep me");
		await send();
		await rest(20);
		expect(
			q("schedule-form")?.querySelector("[role=alert]")?.textContent,
		).toContain("The host refused this");
		expect(boxText()).toBe("Keep me");
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("says a new schedule was added, and an edit says nothing", async () => {
		await render({ prefill: brief });
		await send();
		expect(notices.mock.calls.map(([n]) => n.title)).toEqual([
			"Schedule added",
		]);
		remount();
		notices.mockClear();
		await render({ editing: source });
		await save();
		expect(update).toHaveBeenCalledTimes(1);
		expect(notices).not.toHaveBeenCalled();
	});

	it.each([
		["that starts new threads", undefined, "s-new"],
		["in a thread", "t1", "job-new"],
	])(
		"the added notice's Open goes to the page of a schedule %s",
		async (_, threadId, id) => {
			await render({
				...(threadId ? { threadId } : {}),
				prefill: brief,
			});
			await send();
			const [added] = notices.mock.calls[0] as [{ action: ReactNode }];
			remount();
			await act(async () =>
				root.render(
					<ToastProvider>
						<ToastActionPart.Provider value={ToastAction}>
							<Toast open>{added.action}</Toast>
						</ToastActionPart.Provider>
						<ToastViewport />
					</ToastProvider>,
				),
			);
			expect(navigate).not.toHaveBeenCalled();
			await press(button("Open"));
			expect(navigate.mock.calls).toEqual([
				[{ to: "/schedules/$id", params: { id } }],
			]);
		},
	);

	it("closes an untouched form, and asks before closing a changed one", async () => {
		const onOpenChange = vi.fn();
		await render({ onOpenChange });
		await click("schedule-form-cancel");
		expect(onOpenChange.mock.calls).toEqual([[false]]);
		onOpenChange.mockClear();
		await typeIn(q("composer-input"), "Draft");
		await click("schedule-form-cancel");
		await rest(20);
		expect(document.querySelector("[role=alertdialog]")?.textContent).toContain(
			"Discard changes?",
		);
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("keeps the draft when the schedule refreshes while the form is open", async () => {
		await render({ editing: { ...source, revision: 1 } });
		await typeIn(q("composer-input"), " mine");
		await render({
			editing: { ...source, revision: 2, brief: "Theirs", name: "Theirs" },
		});
		expect(boxText()).toBe("Look at the pool mine");
		expect((q("schedule-name") as HTMLInputElement).value).toBe(
			"Morning check",
		);
	});
});

describe("the thread list", () => {
	const open = async () => {
		await render();
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await rest(20);
	};
	const options = () =>
		Array.from(
			document.querySelectorAll('[data-testid="schedule-thread-option"]'),
		);

	it("shows loading", async () => {
		feed.isPending = true;
		await open();
		expect(q("state-loading")).not.toBeNull();
		expect(options()).toHaveLength(0);
		expect(document.body.textContent).not.toContain("No threads yet");
	});

	it("says it did not load, with Retry", async () => {
		feed = { ...feed, rows: [], isError: true };
		await open();
		expect(q("state-problem")?.textContent).toContain("Threads did not load.");
		await press(q("state-problem")?.querySelector("button"));
		expect(feed.refetch).toHaveBeenCalledTimes(1);
	});

	it("says No threads yet and offers a new thread each time", async () => {
		feed.rows = [];
		await open();
		expect(document.body.textContent).toContain("No threads yet");
		await press(button("Use a new thread each time"));
		expect(q("schedule-thread")).toBeNull();
		expect(q("schedule-project")).not.toBeNull();
	});

	it("says a status word on each thread that is not done, and picks one", async () => {
		feed.rows = [
			row(),
			row({ id: "t2", title: "Broken", status: "failed" as never }),
		];
		await open();
		const [done, failed] = options();
		expect(done?.textContent).not.toContain("Done");
		expect(failed?.textContent).toContain("· Failed");
		await press(failed);
		expect(q("schedule-thread")?.textContent).toBe("Broken");
		expect(options()).toHaveLength(0);
	});

	it("searches a long list and says when nothing matches", async () => {
		feed.rows = Array.from({ length: 9 }, (_, i) =>
			row({ id: `t${i}`, title: `Thread ${i}` }),
		);
		await open();
		await typeIn(q("schedule-thread-search"), "Thread 3");
		await rest(20);
		expect(searched).toContain("Thread 3");
		expect(options()).toHaveLength(1);
		await typeIn(q("schedule-thread-search"), "zzz");
		await rest(20);
		expect(document.body.textContent).toContain("No thread matches “zzz”");
		await press(button("Clear search"));
		expect(options()).toHaveLength(9);
	});

	it("has no search field under nine threads", async () => {
		await open();
		expect(options()).toHaveLength(1);
		expect(q("schedule-thread-search")).toBeNull();
	});
});

describe("the thread list on a phone", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("is a page of its own with a way back, and picking closes it", async () => {
		vi.stubGlobal("matchMedia", (query: string) => ({
			matches: query.includes("max-width"),
			media: query,
			addEventListener: () => {},
			removeEventListener: () => {},
		}));
		await render();
		await click("schedule-choice-thread");
		await click("schedule-thread");
		await rest(20);
		expect(q("schedule-thread-page")).not.toBeNull();
		await press(button("Back to the schedule"));
		expect(q("schedule-thread-page")).toBeNull();
		await click("schedule-thread");
		await press(q("schedule-thread-option"));
		expect(q("schedule-thread-page")).toBeNull();
		expect(q("schedule-thread")?.textContent).toBe("Fix the pool");
	});
});

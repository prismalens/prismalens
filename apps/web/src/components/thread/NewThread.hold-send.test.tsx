// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase } from "@prismalens/wire";
import { act, type ReactNode, Suspense, use } from "react";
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
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";
import {
	type NewThreadSeed,
	peekNewThreadSeed,
	seedNewThread,
} from "./composer/quote";
import { NewThread } from "./NewThread";

const startThread = vi.fn(async () => ({ threadId: "t1" }));
const forkThread = vi.fn(async () => ({ threadId: "child" }));
const parent = { id: "t0", harness: "claude-code" } as const;
const claude = {
	id: parent.harness,
	label: "Claude Code",
	installed: true,
	checked: { outcome: "answers-acp" },
	models: { source: "harness", entries: [] },
};
const opencode = {
	...claude,
	id: "opencode",
	label: "OpenCode",
	readiness: {
		rating: {
			rating: "broken",
			component: "opencode",
			version: "2.5.1",
			note: "cancel never returns",
		},
	},
};
let forking = false;
let agentsHere = false;
vi.mock("./CarryLine", () => ({ CarryLine: () => null }));

vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: () => null,
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: forking || agentsHere ? [claude, opencode] : [],
		effective: forking || agentsHere ? claude : undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: forkThread }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-thread-runs-orpc")
	>()),
	useThread: () => ({ data: { accessLevel: "auto-edits" }, isLoading: false }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>();
	return {
		...actual,
		fetchServerDraft: async () => null,
		useServerDraft: () => ({ data: null, isPending: false }),
		useSaveDraft: () => ({
			mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
		}),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => loadEditorKit());

const base: RunBase = {
	workspace: "worktree",
	branch: "main",
	head: "abc123",
	worktrees: [{ path: "C:/work/shop-fix", branch: "fix/cart" }],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	forking = false;
	agentsHere = false;
	forkThread.mockClear();
	startThread.mockClear();
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = async (
	runBase: RunBase | undefined,
	runBaseLoading: boolean,
	agent?: string,
	over: { project?: string; onRetry?: () => void } = {},
) => {
	await act(async () =>
		root.render(
			<NewThread
				subject={{ kind: "project", repositoryId: over.project ?? "r1" }}
				branch={runBase?.branch ?? null}
				runBase={runBase}
				runBaseLoading={runBaseLoading}
				onRetryRunBase={over.onRetry}
				agent={agent}
			/>,
		),
	);
	await settleEditor();
};

const sendBtn = () =>
	container.querySelector<HTMLButtonElement>('[data-testid="composer-send"]');
const inputBox = () =>
	container.querySelector<HTMLElement>('[data-testid="composer-input"]');

it("a box whose first draw React throws away still opens with its quote, then drops it and keeps the agent", async () => {
	const seed: NewThreadSeed = {
		quotes: [
			{
				key: "q1",
				quote: {
					source: {
						threadId: "11111111-1111-4111-8111-111111111111",
						kind: "transcript",
					},
					text: "a leaked transaction holds them",
				},
				cut: false,
			},
		],
		references: [],
		harness: parent.harness,
	};
	seedNewThread("ask", seed);
	let arrive: () => void = () => {};
	const late = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	const Late = () => {
		use(late);
		return null;
	};
	// A part beside the box that is not ready yet: nothing drawn so far is kept.
	await act(async () =>
		root.render(
			<Suspense>
				<NewThread draft="ask" subject={{ kind: "none" }} branch={null} />
				<Late />
			</Suspense>,
		),
	);
	expect(inputBox()).toBeNull();
	expect(peekNewThreadSeed("ask")).toEqual(seed);

	await act(async () => arrive());
	await settleEditor();
	const box = inputBox();
	if (!box) throw new Error("composer-input missing");
	const quotes: unknown[] = [];
	getEditor(box).state.doc.descendants((n) => {
		if (n.type.name === "chip") quotes.push(n.attrs.quote);
	});
	expect(quotes).toEqual([seed.quotes[0]?.quote]);
	expect(peekNewThreadSeed("ask")).toEqual({ ...seed, quotes: [] });
});

it("Run anyway on a Claude Code fork warns about the selected OpenCode version and sends consent for OpenCode", async () => {
	forking = true;
	seedNewThread("fork", {
		quotes: [],
		references: [],
		forkOf: { id: parent.id },
		harness: parent.harness,
	});
	const draw = async (agent?: string) => {
		await act(async () =>
			root.render(
				<NewThread
					draft="fork"
					subject={{ kind: "none" }}
					branch={null}
					agent={agent}
				/>,
			),
		);
		await settleEditor();
	};
	await draw();
	const box = inputBox();
	if (!box) throw new Error("composer-input missing");
	await act(async () => {
		getEditor(box).commands.insertContent("continue");
	});
	expect(sendBtn()?.disabled).toBe(false);
	await draw("opencode");
	expect(container.textContent).toContain(
		"OpenCode 2.5.1 doesn't work with PrismaLens: cancel never returns.",
	);
	expect(sendBtn()?.disabled).toBe(true);
	expect(forkThread).not.toHaveBeenCalled();
	const accept = Array.from(container.querySelectorAll("button")).find(
		(b) => b.textContent?.trim() === "Run anyway",
	);
	if (!accept) throw new Error("Run anyway missing");
	await act(async () => accept.click());
	expect(forkThread.mock.calls).toEqual([
		[
			{
				id: "t0",
				mode: "fork",
				text: "continue",
				harness: "opencode",
				accessLevel: "auto-edits",
				acceptRating: true,
			},
		],
	]);
	expect(startThread).not.toHaveBeenCalled();
});

describe("Enter pressed while the project's workspaces load", () => {
	const type = (text: string) =>
		act(async () => {
			const box = inputBox();
			if (!box) throw new Error("composer-input missing");
			getEditor(box).commands.insertContent(text);
		});
	const enter = () =>
		act(async () => {
			inputBox()?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
	const waits = () => sendBtn()?.querySelector('[data-ring="busy"]') != null;
	const texts = () =>
		(startThread.mock.calls as unknown as [{ text: string }][]).map(
			([input]) => input.text,
		);

	it("sends once, by itself, when they have loaded, and Send shows its busy mark until then", async () => {
		await render(undefined, true);
		await type("go");
		expect(waits()).toBe(false);
		await enter();
		await enter();
		expect(texts()).toEqual([]);
		expect(sendBtn()?.disabled).toBe(true);
		expect(waits()).toBe(true);

		await render(base, false);
		expect(startThread.mock.calls).toEqual([
			[
				expect.objectContaining({
					text: "go",
					subject: { kind: "project", repositoryId: "r1" },
				}),
			],
		]);
		expect(waits()).toBe(false);
	});

	it("sends nothing when they load and Enter was never pressed", async () => {
		await render(undefined, true);
		await type("go");
		await render(base, false);
		expect(texts()).toEqual([]);
		expect(sendBtn()?.disabled).toBe(false);
	});

	it("is dropped by an edit: the text stays for the person to send", async () => {
		await render(undefined, true);
		await type("go");
		await enter();
		await type(" on");
		expect(waits()).toBe(false);
		await render(base, false);
		expect(texts()).toEqual([]);
		expect(inputBox()?.textContent).toBe("go on");
		await enter();
		expect(texts()).toEqual(["go on"]);
	});

	it("is dropped by another project, whose box never sends it", async () => {
		await render(undefined, true);
		await type("go");
		await enter();
		await render(undefined, true, undefined, { project: "r2" });
		expect(waits()).toBe(false);
		await render(base, false, undefined, { project: "r2" });
		await render(base, false);
		expect(texts()).toEqual([]);
	});

	it("is dropped when they can't be read: the box says so and keeps the text", async () => {
		await render(undefined, true);
		await type("go");
		await enter();
		await render(undefined, false, undefined, { onRetry: () => undefined });
		expect(texts()).toEqual([]);
		expect(waits()).toBe(false);
		expect(inputBox()?.textContent).toBe("go");
		expect(container.textContent).toContain(
			"Couldn't read this project's worktrees.",
		);
	});
});

describe("NewThread on a project of many repositories", () => {
	const askToChoose = (
		chooseRoots = [
			{ memberId: "m1", name: "api" },
			{ memberId: "m2", name: "web" },
		],
	) =>
		startThread.mockRejectedValueOnce(
			Object.assign(new Error("Choose which repositories to open."), {
				data: { chooseRoots, revision: 7 },
			}),
		);
	const sent = () =>
		(startThread.mock.calls as unknown as [Record<string, unknown>][]).map(
			([input]) => input,
		);

	it("Open all under an agent rated broken since waits for Run anyway, which then opens every repository", async () => {
		agentsHere = true;
		askToChoose();
		await render(base, false);
		const box = inputBox();
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		await act(async () => sendBtn()?.click());
		await render(base, false, "opencode");
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="composer-open-all"]')
				?.click(),
		);
		expect(sent().map((i) => [i.harness, i.acceptRating])).toEqual([
			["claude-code", undefined],
		]);
		const accept = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Run anyway",
		);
		if (!accept) throw new Error("Run anyway missing");
		await act(async () => accept.click());
		expect(sent().map((i) => [i.harness, i.acceptRating, i.roots])).toEqual([
			["claude-code", undefined, undefined],
			["opencode", true, [{ memberId: "m1" }, { memberId: "m2" }]],
		]);
	});

	it("Run anyway given before the choice still holds for Open all with the same agent", async () => {
		agentsHere = true;
		askToChoose();
		await render(base, false, "opencode");
		const box = inputBox();
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		const accept = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Run anyway",
		);
		if (!accept) throw new Error("Run anyway missing");
		await act(async () => accept.click());
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="composer-open-all"]')
				?.click(),
		);
		expect(sent().map((i) => [i.harness, i.acceptRating, i.roots])).toEqual([
			["opencode", true, undefined],
			["opencode", true, [{ memberId: "m1" }, { memberId: "m2" }]],
		]);
	});

	it("offers the only repository left by name", async () => {
		askToChoose([{ memberId: "m2", name: "web" }]);
		await render(base, false);
		const box = inputBox();
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		await act(async () => sendBtn()?.click());
		expect(
			container.querySelector('[data-testid="composer-open-all"]')?.textContent,
		).toBe("Open web");
	});

	it("keeps the typed text when asked to choose, and Open all sends it to every repository of the list it was shown", async () => {
		askToChoose();
		await render(base, false);
		const box = inputBox();
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		await act(async () => sendBtn()?.click());
		expect(box.textContent).toBe("go");
		const openAll = container.querySelector<HTMLButtonElement>(
			'[data-testid="composer-open-all"]',
		);
		expect(openAll?.textContent).toBe("Open all 2");
		await act(async () => openAll?.click());
		expect(sent().map((i) => [i.text, i.roots, i.projectRevision])).toEqual([
			["go", undefined, undefined],
			["go", [{ memberId: "m1" }, { memberId: "m2" }], 7],
		]);
	});
});

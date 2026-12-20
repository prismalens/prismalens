// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase } from "@prismalens/contracts";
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
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";
import { seedNewThread } from "./composer/quote";
import { NewThread } from "./NewThread";

const startThread = vi.fn(async () => ({ investigationId: "t1" }));
const forkThread = vi.fn(async () => ({ investigationId: "child" }));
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
vi.mock("./CarryLine", () => ({ CarryLine: () => null }));

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: forking ? [claude, opencode] : [],
		effective: forking ? claude : undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: vi.fn() }),
	useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
	useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: forkThread }),
	useThreadSettings: () => ({ data: undefined }),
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
) => {
	await act(async () =>
		root.render(
			<NewThread
				subject={{ kind: "project", repositoryId: "r1" }}
				branch={runBase?.branch ?? null}
				runBase={runBase}
				runBaseLoading={runBaseLoading}
			/>,
		),
	);
	await settleEditor();
};

const sendBtn = () =>
	container.querySelector<HTMLButtonElement>('[data-testid="composer-send"]');
const inputBox = () =>
	container.querySelector<HTMLElement>('[data-testid="composer-input"]');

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
				acceptRating: true,
			},
		],
	]);
	expect(startThread).not.toHaveBeenCalled();
});

describe("NewThread holds Send while runBaseLoading is true (COMP1)", () => {
	it("disables Send and ignores Enter while runBaseLoading is true, then sends once runBase arrives", async () => {
		await render(undefined, true);
		const box = inputBox();
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		expect(sendBtn()?.disabled).toBe(true);
		await act(async () =>
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		expect(startThread).not.toHaveBeenCalled();

		await render(base, false);
		expect(sendBtn()?.disabled).toBe(false);
		await act(async () =>
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		expect(startThread).toHaveBeenCalledTimes(1);
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "go",
				subject: { kind: "project", repositoryId: "r1" },
			}),
		);
	});
});

describe("NewThread on a project of many repositories", () => {
	it("keeps the typed text when asked to choose, and Open all sends every repository", async () => {
		startThread.mockRejectedValueOnce(
			Object.assign(new Error("Choose which repositories to open."), {
				data: {
					chooseRoots: [
						{ memberId: "m1", name: "api" },
						{ memberId: "m2", name: "web" },
					],
				},
			}),
		);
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
		await act(async () => sendBtn()?.click());
		expect(
			(startThread.mock.calls as unknown as [Record<string, unknown>][]).map(
				([input]) => [input.text, input.roots],
			),
		).toEqual([
			["go", undefined],
			["go", [{ memberId: "m1" }, { memberId: "m2" }]],
		]);
	});
});

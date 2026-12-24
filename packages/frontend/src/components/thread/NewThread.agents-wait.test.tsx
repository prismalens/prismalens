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
import { ComposerStandIn, dropStandInText } from "./ComposerStandIn";
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";
import { NewThread } from "./NewThread";

const startThread = vi.fn(async () => ({ investigationId: "t1" }));
const claude = {
	id: "claude-code",
	label: "Claude Code",
	installed: true,
	checked: { outcome: "answers-acp" },
	models: { source: "harness", entries: [] },
};
/** What `useAgentChoice` answers at the next render. */
let agents: "loading" | "loaded" | "unread" = "loading";

vi.mock("./CarryLine", () => ({ CarryLine: () => null }));
vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: agents === "loaded" ? [claude] : [],
		effective: agents === "loaded" ? claude : undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: agents === "loading",
		unread: agents === "unread",
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({
		mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
	}),
}));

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
	agents = "loading";
	startThread.mockClear();
	localStorage.clear();
	dropStandInText();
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
	onFocusBox?: () => void,
	failed = false,
) => {
	await act(async () =>
		root.render(
			<NewThread
				subject={{ kind: "project", repositoryId: "r1" }}
				branch={runBase?.branch ?? null}
				runBase={runBase}
				runBaseLoading={!runBase && !failed}
				onRetryRunBase={failed ? () => undefined : undefined}
				onFocusBox={onFocusBox}
			/>,
		),
	);
	await settleEditor();
};

const inputBox = () => {
	const box = container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	);
	if (!box) throw new Error("composer-input missing");
	return box;
};
const type = (text: string) =>
	act(async () => {
		getEditor(inputBox()).commands.insertContent(text);
	});
const enter = () =>
	act(async () => {
		inputBox().dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		);
	});
const started = () =>
	(
		startThread.mock.calls as unknown as [{ text: string; harness?: string }][]
	).map(([input]) => [input.text, input.harness]);

describe("Enter pressed while the agents load", () => {
	it("starts no thread until they arrive, then exactly one with that agent", async () => {
		await render(base);
		await type("go");
		await enter();
		expect(started()).toEqual([]);
		agents = "loaded";
		await render(base);
		await render(base);
		expect(started()).toEqual([["go", "claude-code"]]);
	});

	it.each([
		["agents first", { agents: "loaded", runBase: undefined }],
		["run base first", { agents: "loading", runBase: base }],
	] as const)(
		"from the stand-in waits for the agents and the run base, %s",
		async (_, half) => {
			await act(async () =>
				root.render(<ComposerStandIn placeholder="Ask anything" />),
			);
			const field = container.querySelector("textarea");
			if (!field) throw new Error("stand-in field missing");
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLTextAreaElement.prototype,
					"value",
				)?.set?.call(field, "go");
				field.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await act(async () => {
				field.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			await render(undefined);
			expect(started()).toEqual([]);
			agents = half.agents;
			await render(half.runBase);
			expect(started()).toEqual([]);
			agents = "loaded";
			await render(base);
			await render(base);
			expect(started()).toEqual([["go", "claude-code"]]);
		},
	);

	it("is dropped when they can't be read: the text stays and a new Enter starts once", async () => {
		await render(base);
		await type("go");
		await enter();
		expect(started()).toEqual([]);
		agents = "unread";
		await render(base);
		await render(base);
		expect(started()).toEqual([]);
		expect(inputBox().textContent).toBe("go");
		expect(container.querySelectorAll('[data-ring="busy"]').length).toBe(0);
		await enter();
		expect(started()).toEqual([["go", undefined]]);
	});

	it.each([
		["workspaces", "the agents"],
		["agents", "the workspaces"],
	])(
		"is dropped when the %s can't be read while %s still load, so a later read never sends it",
		async (fails) => {
			await render(undefined);
			await type("go");
			await enter();
			expect(container.querySelectorAll('[data-ring="busy"]').length).toBe(1);
			agents = fails === "agents" ? "unread" : "loading";
			await render(undefined, undefined, fails === "workspaces");
			expect(container.querySelectorAll('[data-ring="busy"]').length).toBe(0);
			agents = fails === "agents" ? "loaded" : "loading";
			await render(fails === "agents" ? undefined : base);
			agents = "loaded";
			await render(base);
			await render(base);
			expect(started()).toEqual([]);
			expect(inputBox().textContent).toBe("go");
			await enter();
			expect(started()).toEqual([["go", "claude-code"]]);
		},
	);

	it("pressed after one read failed and while the other loads sends nothing", async () => {
		await render(undefined, undefined, true);
		await type("go");
		await enter();
		expect(started()).toEqual([]);
		agents = "loaded";
		await render(base);
		await render(base);
		expect(started()).toEqual([]);
		expect(inputBox().textContent).toBe("go");
	});

	it("keeps the waiting Enter and the box when the caller starts passing onFocusBox", async () => {
		const onFocusBox = vi.fn();
		const ring = () => container.querySelectorAll('[data-ring="busy"]').length;
		agents = "loaded";
		await render(undefined);
		await type("go");
		await enter();
		const box = inputBox();
		expect(ring()).toBe(1);

		await render(undefined, onFocusBox);
		expect(started()).toEqual([]);
		// Soft, so a lost send below is reported beside a replaced box.
		expect.soft(inputBox() === box, "the same box element").toBe(true);
		expect.soft(ring(), "Send's busy rings").toBe(1);

		await render(base, onFocusBox);
		expect.soft(started()).toEqual([["go", "claude-code"]]);

		onFocusBox.mockClear();
		await act(async () => {
			inputBox().blur();
			inputBox().focus();
		});
		expect(onFocusBox).toHaveBeenCalledTimes(1);
	});
});

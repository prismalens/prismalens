// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";
import { NewThread } from "./NewThread";

let effective: HarnessStatus | undefined;
let instances: AgentInstance[] = [];
const startThread = vi.fn(async (_input: { agentInstance?: string }) => ({
	investigationId: "t1",
}));

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: effective ? [effective] : [],
		instances,
		effective,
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
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const checked = {
	at: "",
	outcome: "answers-acp",
	detail: "",
	version: null,
	companionVersion: null,
	servedModel: null,
	effort: null,
	modes: null,
	efforts: null,
	images: false,
	sandbox: null,
} as const;
/** Answers, its provider sign-in not checked: the gate warns and still sends. */
const unconfirmed = {
	id: "codex",
	label: "Codex",
	binary: "codex",
	installed: true,
	runnable: true,
	tested: null,
	install: "npm i -g @openai/codex",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "Run `codex login` in a terminal",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	signIn: null,
	providerSignIn: "unchecked",
	models: { source: "harness", asOf: "", entries: [] },
	checked,
} as HarnessStatus;
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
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

// The editor's code loads after the box paints; these tests start with it loaded.
beforeAll(() => loadEditorKit());

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	startThread.mockClear();
	instances = [];
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

it("sends a typed report with its arguments and quote", async () => {
	effective = unconfirmed;
	await act(async () =>
		root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
	);
	await settleEditor();
	const box = container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	);
	if (!box) throw new Error("missing composer input");
	const quote = {
		source: {
			threadId: "11111111-1111-4111-8111-111111111111",
			kind: "transcript" as const,
		},
		text: "the quoted slice",
	};
	await act(async () => {
		getEditor(box).commands.setContent({
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{ type: "text", text: "/report Inspect latency " },
						{ type: "chip", attrs: { chip: "quote", quote, cut: false } },
					],
				},
			],
		});
	});
	await act(async () =>
		box.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		),
	);
	await act(async () =>
		box.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		),
	);
	expect(startThread).toHaveBeenCalledOnce();
	expect(startThread).toHaveBeenCalledWith({
		subject: { kind: "none" },
		text: "Inspect latency",
		quotes: [quote],
		kind: "report",
		harness: "codex",
		accessLevel: "supervised",
		draftScope: "new:home",
		signal: expect.any(AbortSignal),
		attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
	});
});

it("sends a typed report after a quote with its arguments and quote", async () => {
	effective = unconfirmed;
	await act(async () =>
		root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
	);
	await settleEditor();
	const box = container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	);
	if (!box) throw new Error("missing composer input");
	const quote = {
		source: {
			threadId: "11111111-1111-4111-8111-111111111111",
			kind: "transcript" as const,
		},
		text: "the quoted slice",
	};
	await act(async () => {
		getEditor(box).commands.setContent({
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{ type: "chip", attrs: { chip: "quote", quote, cut: false } },
						{ type: "text", text: " /report Inspect latency" },
					],
				},
			],
		});
	});
	await act(async () =>
		box.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		),
	);
	await act(async () =>
		box.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		),
	);
	expect(startThread).toHaveBeenCalledOnce();
	expect(startThread).toHaveBeenCalledWith({
		subject: { kind: "none" },
		text: "Inspect latency",
		quotes: [quote],
		kind: "report",
		harness: "codex",
		accessLevel: "supervised",
		draftScope: "new:home",
		signal: expect.any(AbortSignal),
		attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
	});
});

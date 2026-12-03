// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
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
import { NewThread } from "./NewThread";

let effective: HarnessStatus | undefined;
const startThread = vi.fn(async () => ({ investigationId: "t1" }));

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: effective ? [effective] : [],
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
/** Needs a sign-in before it answers: the gate blocks the send. */
const signedOut = {
	...unconfirmed,
	providerSignIn: undefined,
	checked: { ...checked, outcome: "sign-in-needed" },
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
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = async (agent: HarnessStatus, quiet?: boolean) => {
	effective = agent;
	await act(async () =>
		root.render(
			<NewThread subject={{ kind: "none" }} branch={null} quiet={quiet} />,
		),
	);
	await settleEditor();
};

const under = () =>
	container.querySelector('[data-testid="composer-blocked"]')?.textContent ??
	null;

/** Types `text` into the box and presses Enter, then clicks Send, as a user would. */
async function trySend(text: string) {
	const box = container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	) as HTMLElement;
	await act(async () => {
		getEditor(box).commands.insertContent(text);
	});
	await act(async () =>
		box.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		),
	);
	await act(async () =>
		container
			.querySelector<HTMLButtonElement>('[data-testid="composer-send"]')
			?.click(),
	);
}

describe("NewThread beside a panel that explains the agent (#1239 design round 3)", () => {
	it("shows the gate's warning under the box when it is not quiet, and still sends", async () => {
		await render(unconfirmed);
		const warning = under();
		await trySend("rename it");
		expect([warning, startThread.mock.calls.length]).toEqual([
			"Codex: sign-in not checked. Check it in Settings, Agent.",
			1,
		]);
	});

	it("drops the gate's warning when quiet, and still sends", async () => {
		await render(unconfirmed, true);
		const warning = under();
		await trySend("rename it");
		expect([warning, startThread.mock.calls.length]).toEqual([null, 1]);
	});

	it("still blocks the send when quiet: the reason shows, and no thread starts", async () => {
		await render(signedOut, true);
		const reason = under();
		await trySend("rename it");
		expect([reason, startThread.mock.calls.length]).toEqual([
			"Codex is not signed in to its model provider. Run codex login in a terminal, then retry. Check it in Settings, Agent.",
			0,
		]);
	});
});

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
import { loadEditorKit } from "@/components/thread/composer/editor/load-kit";
import { settleEditor } from "@/components/thread/composer/editor/test-helpers";
import { HomeComposer, type NewThreadSearch } from "./HomeComposer";

const h = vi.hoisted(() => ({
	harnesses: [] as unknown[],
	/** The agent the box falls back to; none leaves the box without one. */
	effective: undefined as unknown,
}));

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
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: vi.fn() }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("./AgentRecovery", () => ({
	AgentRecovery: ({ agentId }: { agentId?: string }) => (
		<span data-testid="agent-recovery" data-agent={agentId} />
	),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
	useAgentChoice: () => ({
		isLoading: false,
		harnesses: h.harnesses,
		effective: h.effective,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
	}),
}));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data: { data: [{ id: "r1", fullName: "acme/api" }] },
		isLoading: false,
		isPending: false,
		failure: null,
		settled: true,
	});
	return {
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
		useCreateIncident: () => ({ mutateAsync: vi.fn() }),
		useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
		useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
		useServices: () => ({ data: { data: [] } }),
		useRepositories,
		useAllRepositories: useRepositories,
	};
});
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useRunBase: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useProjectSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/kit/Picker", () => ({ Picker: () => null }));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));
vi.mock("./HomeHandover", () => ({ HomeHandover: () => null }));

const codex = (providerSignIn: "signed-in" | "signed-out") =>
	({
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
		providerSignIn,
		models: { source: "harness", asOf: "", entries: [] },
		checked: {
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
		},
	}) as HarnessStatus;

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
// The editor's code loads after the box paints; these tests start with it loaded.
beforeAll(() => loadEditorKit());
beforeEach(() => {
	h.harnesses = [];
	h.effective = undefined;
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

/** Home with `search` over `agent`, the real box under it; `live` false leaves the box without an agent. */
async function home(
	search: NewThreadSearch,
	agent: HarnessStatus,
	live = true,
) {
	h.harnesses = [agent];
	h.effective = live ? agent : undefined;
	await act(async () => root.render(<HomeComposer search={search} />));
	await settleEditor();
	return [
		container.querySelector('[data-testid="composer-blocked"]')?.textContent ??
			null,
		container
			.querySelector('[data-testid="agent-recovery"]')
			?.getAttribute("data-agent") ?? null,
	];
}

describe("Home's setup panel and the box speak with one voice (#1239 design round 3)", () => {
	it("keeps the box's own notice and shows no panel with no setup asked", async () => {
		expect(await home({}, codex("signed-out"))).toEqual([
			"Codex is not signed in to its provider. Sign in with its own CLI, then retry. Check it in Settings, Agent.",
			null,
		]);
	});

	it("shows the panel for an agent the hand-off set up, though it is ready", async () => {
		expect(await home({ setup: "codex" }, codex("signed-in"))).toEqual([
			null,
			"codex",
		]);
	});

	it("hides the box's notice and shows the panel while a setup that said ready finds the agent not ready", async () => {
		expect(await home({ setup: "ready" }, codex("signed-out"))).toEqual([
			null,
			"codex",
		]);
	});

	it("shows neither notice nor panel once a ready setup finds the agent ready", async () => {
		expect(await home({ setup: "ready" }, codex("signed-in"))).toEqual([
			null,
			null,
		]);
	});

	it("hides the box's notice but shows no panel before the box names its agent", async () => {
		expect(await home({ setup: "codex" }, codex("signed-out"), false)).toEqual([
			null,
			null,
		]);
	});
});

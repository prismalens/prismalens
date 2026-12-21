// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({ efforts: [] as unknown[] }));

// Home, NewThread, Composer and the effort chip are real; what asks the API is stubbed.
vi.mock("@/components/agent/AgentPicker", async (importOriginal) => {
	const codex = () => ({
		id: "codex",
		label: "Codex",
		installed: true,
		models: { entries: [] },
		checked: { outcome: "answers-acp", efforts: h.efforts },
	});
	return {
		...(await importOriginal<
			typeof import("@/components/agent/AgentPicker")
		>()),
		ModelChip: () => null,
		unreadyReason: () => null,
		useAgentChoice: () => ({
			harnesses: [codex()],
			effective: codex(),
			model: "gpt-x",
			models: {},
			efforts: {},
			axes: { accessLevels: {} },
			isLoading: false,
		}),
	};
});
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data: { data: [] },
		isLoading: false,
		isPending: false,
		failure: null,
		settled: true,
	});
	return {
		useServices: () => ({ data: { data: [] } }),
		useRepositories,
		useAllRepositories: useRepositories,
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
		useCreateIncident: () => ({ mutateAsync: vi.fn() }),
		useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
		useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
	};
});
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useRunBase: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: vi.fn() }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useProjectSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-references-orpc")
	>()),
	useReferenceSearch: () => ({
		data: undefined,
		isFetching: false,
		error: null,
	}),
	useReferenceUse: () => ({ mutate: vi.fn() }),
	useResolveLinks: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({
		mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
	}),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));
vi.mock("./HomeHandover", () => ({ HomeHandover: () => null }));
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

let container: HTMLDivElement;
let root: Root;
beforeAll(() => loadEditorKit());
beforeEach(() => {
	localStorage.clear();
	h.efforts = [];
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

async function render() {
	await act(async () => root.render(<HomeComposer />));
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	await settleEditor();
}
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe("Home's composer effort chip (COMP1)", () => {
	it("is absent when the agent lists no effort levels", async () => {
		await render();
		expect(q("composer-input")).not.toBeNull();
		expect(q("effort-chip")).toBeNull();
	});

	it("is shown when the agent lists effort levels", async () => {
		h.efforts = [{ id: "high", name: "High", default: true }];
		await render();
		expect(q("effort-chip")?.getAttribute("aria-label")).toBe("Effort: High");
	});
});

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
import {
	getEditor,
	settleEditor,
} from "@/components/thread/composer/editor/test-helpers";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({
	retry: vi.fn(),
	startThread: vi.fn(async () => ({ investigationId: "t1" })),
	failure: null as RepositoriesFailure | null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => vi.fn(),
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/lib/api/hooks", async (importOriginal) => {
	const useRepositories = () => ({
		data: undefined,
		isLoading: false,
		isPending: false,
		failure: h.failure,
		settled: true,
	});
	return {
		...(await importOriginal<typeof import("@/lib/api/hooks")>()),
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
	useRunBase: () => ({ data: undefined, isPending: false, isError: false }),
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useProjectSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: { canEdit: false } }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-threads-orpc")
	>()),
	useStartThread: () => ({ mutateAsync: h.startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({
		mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
	}),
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
vi.mock("@/components/agent/AgentPicker", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/AgentPicker")>()),
	ModelChip: () => <span />,
	EffortChip: () => <span />,
	ModeChip: () => <span />,
	effortLevels: () => [],
	useAgentChoice: () => ({
		harnesses: [],
		effective: undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/usage/UsageLimitsPanel", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/components/usage/UsageLimitsPanel")
	>()),
	ComposerUsageRing: () => null,
}));
vi.mock("./HomeHandover", () => ({ HomeHandover: () => null }));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeAll(() => loadEditorKit());

beforeEach(() => {
	localStorage.clear();
	h.retry.mockReset();
	h.startThread.mockClear();
	h.failure = {
		error: new Error("down"),
		partial: false,
		retry: h.retry,
	};
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("HomeComposer when the first project page fails (COMP1)", () => {
	it("with a project picked in the URL, does not hold Send, hides workspace-reserve, and shows Projects did not load. with Retry", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<HomeComposer search={{ project: "r1" }} />
				</TooltipProvider>,
			),
		);
		await settleEditor();

		expect(
			container.querySelector('[data-testid="workspace-reserve"]'),
		).toBeNull();

		const problem = container.querySelector(
			'[data-testid="composer-top"] [data-testid="state-problem"]',
		);
		expect(problem?.textContent).toBe("Projects did not load.Retry");

		const retry = problem?.querySelector<HTMLButtonElement>("button");
		if (!retry) throw new Error("Retry button missing");
		await act(async () => retry.click());
		expect(h.retry).toHaveBeenCalledTimes(1);

		const box = container.querySelector<HTMLElement>(
			'[data-testid="composer-input"]',
		);
		if (!box) throw new Error("composer-input missing");
		await act(async () => {
			getEditor(box).commands.insertContent("go");
		});
		const send = container.querySelector<HTMLButtonElement>(
			'[data-testid="composer-send"]',
		);
		expect(send?.disabled).toBe(false);
		await act(async () => send?.click());
		expect(h.startThread).toHaveBeenCalledTimes(1);
		expect(h.startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "go",
				subject: { kind: "project", repositoryId: "r1" },
			}),
		);
	});
});

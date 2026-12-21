// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportDone } from "@/components/projects/ImportProjects";
import { HomeComposer, type NewThreadSearch } from "./HomeComposer";

const h = vi.hoisted(() => ({
	box: null as {
		agent?: string;
		top?: ReactNode;
		onAgent: (a: { id: string | undefined; model: string }) => void;
	} | null,
	recovery: null as { onAgentAdded: (id: string) => void } | null,
	flow: null as { onImported: (d: ImportDone) => void } | null,
}));

vi.mock("@/components/thread/NewThread", () => ({
	NewThread: (props: NonNullable<typeof h.box>) => {
		h.box = props;
		return props.top;
	},
}));
vi.mock("./AgentRecovery", () => ({
	AgentRecovery: (props: NonNullable<typeof h.recovery>) => {
		h.recovery = props;
		return null;
	},
}));
vi.mock("@/components/projects/AddProjectFlow", () => ({
	AddProjectFlow: (props: NonNullable<typeof h.flow>) => {
		h.flow = props;
		return null;
	},
}));
// The import's pick is use-import-handoff's own seam: here it answers agent B for project r2.
vi.mock("./use-import-handoff", () => ({
	useImportHandOff: () => (repositoryId: string) => ({
		project: repositoryId,
		draft: "d2",
		setup: "codex",
		agent: "codex",
	}),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	useAgentChoice: () => ({ isLoading: false, harnesses: [], models: {} }),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data: { data: [] },
		isLoading: false,
		isPending: false,
		failure: null,
		settled: true,
	});
	return {
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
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

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.box = null;
	h.recovery = null;
	h.flow = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

/** Home with its address held in state, as the route does. */
function Host() {
	const [search, setSearch] = useState<NewThreadSearch>({ setup: "none" });
	return (
		<HomeComposer
			search={search}
			onSearch={(next) => setSearch((prev) => ({ ...prev, ...next }))}
		/>
	);
}

describe("Home's agent switch and a later import hand-off (#1239)", () => {
	it("opens the next project's composer on the agent its import picked, not the agent the setup panel switched to", async () => {
		await act(async () => root.render(<Host />));
		await act(async () => h.box?.onAgent({ id: "codex", model: "" }));
		await act(async () => h.recovery?.onAgentAdded("claude-code"));
		const afterSetup = h.box?.agent;
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>(
					'[data-testid="composer-add-project"]',
				)
				?.click(),
		);
		await act(async () =>
			h.flow?.onImported({
				added: 1,
				repositoryId: "r2",
				agents: [{ agent: "codex", lastUsed: 1 }],
			}),
		);
		expect([afterSetup, h.box?.agent]).toEqual(["claude-code", "codex"]);
	});
});

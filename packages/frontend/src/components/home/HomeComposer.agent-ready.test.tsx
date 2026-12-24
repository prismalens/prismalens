// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({ agent: {} as { id: string }, check: vi.fn() }));

// The box reports the agent it will send to; that report is all this file needs of it.
vi.mock("@/components/thread/NewThread", () => ({
	NewThread: ({
		onAgent,
	}: {
		onAgent: (a: { id: string; model: string }) => void;
	}) => {
		const { id } = h.agent;
		useEffect(() => onAgent({ id, model: "" }), [onAgent, id]);
		return null;
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	useAgentChoice: () => ({ isLoading: false, harnesses: [h.agent] }),
}));
vi.mock("./AgentRecovery", () => ({ AgentRecovery: () => null }));
vi.mock("./use-import-handoff", () => ({ useImportHandOff: () => vi.fn() }));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/api/hooks", () => ({
	useAllRepositories: () => ({ data: undefined }),
	useCheckHarness: () => ({ mutate: h.check, isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useRunBase: () => ({ data: undefined }),
	runBaseLabel: () => "",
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

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.check.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = async (agent: Record<string, unknown> & { id: string }) => {
	h.agent = {
		installed: true,
		checked: null,
		models: { source: "harness", asOf: "", entries: [] },
		...agent,
	} as { id: string };
	await act(async () => root.render(<HomeComposer />));
};

// Each case uses its own id: Home asks once per id per page load, which would hide a lost guard.
describe("Home checks the box's never-checked agent (#1215)", () => {
	it("asks for one background check of an installed, never-checked agent, however often it renders", async () => {
		await render({ id: "claude-code" });
		await render({ id: "claude-code" });
		expect(h.check).toHaveBeenCalledExactlyOnceWith({
			id: "claude-code",
			background: true,
		});
	});

	it.each([
		["already answered", { id: "codex", checked: { outcome: "answers-acp" } }],
		["is not installed", { id: "opencode", installed: false }],
		["is being checked", { id: "copilot", checking: true }],
	])("asks for no check of an agent that %s", async (_why, agent) => {
		await render(agent);
		expect(h.check).not.toHaveBeenCalled();
	});
});

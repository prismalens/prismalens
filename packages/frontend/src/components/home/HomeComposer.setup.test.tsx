// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeComposer, type NewThreadSearch } from "./HomeComposer";

const h = vi.hoisted(() => ({
	harnesses: [] as unknown[],
	box: null as {
		quiet?: boolean;
		onAgent?: (a: { id: string | undefined; model: string }) => void;
	} | null,
}));

vi.mock("@/components/thread/NewThread", () => ({
	NewThread: (props: NonNullable<typeof h.box>) => {
		h.box = props;
		return null;
	},
}));
vi.mock("./AgentRecovery", () => ({
	AgentRecovery: ({ agentId }: { agentId?: string }) => (
		<span data-testid="agent-recovery" data-agent={agentId} />
	),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	useAgentChoice: () => ({
		isLoading: false,
		harnesses: h.harnesses,
		models: {},
	}),
}));
vi.mock("@/lib/api/hooks", () => ({
	useServices: () => ({ data: { data: [] } }),
	useRepositories: () => ({
		data: { data: [{ id: "r1", fullName: "acme/api" }] },
	}),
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
vi.mock("./HomePurpose", () => ({ HomePurpose: () => null }));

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
beforeEach(() => {
	h.harnesses = [];
	h.box = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

/** Home with `search`, the box sending to Codex once `live` (as NewThread reports it). */
async function home(
	search: NewThreadSearch,
	agent: HarnessStatus,
	live = true,
) {
	h.harnesses = [agent];
	await act(async () => root.render(<HomeComposer search={search} />));
	if (live) await act(async () => h.box?.onAgent?.({ id: "codex", model: "" }));
	return [
		h.box?.quiet,
		container
			.querySelector('[data-testid="agent-recovery"]')
			?.getAttribute("data-agent") ?? null,
	];
}

describe("Home's setup panel and the box speak with one voice (#1239 design round 3)", () => {
	it("keeps the box's own notice and shows no panel with no setup asked", async () => {
		expect(await home({}, codex("signed-out"))).toEqual([false, null]);
	});

	it("quiets the box and shows the panel for an agent the hand-off set up, though it is ready", async () => {
		expect(await home({ setup: "codex" }, codex("signed-in"))).toEqual([
			true,
			"codex",
		]);
	});

	it("quiets the box and shows the panel while a setup that said ready finds the agent not ready", async () => {
		expect(await home({ setup: "ready" }, codex("signed-out"))).toEqual([
			true,
			"codex",
		]);
	});

	it("keeps the box's own notice and shows no panel once a ready setup finds the agent ready", async () => {
		expect(await home({ setup: "ready" }, codex("signed-in"))).toEqual([
			false,
			null,
		]);
	});

	it("quiets the box but shows no panel before the box names its agent", async () => {
		expect(await home({ setup: "codex" }, codex("signed-out"), false)).toEqual([
			true,
			null,
		]);
	});
});

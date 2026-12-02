// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewThread } from "./NewThread";

/** What the box was last given to say about the agent. */
let shown: { notice?: unknown; blockedReason?: unknown } = {};
let effective: HarnessStatus | undefined;

vi.mock("./Composer", () => ({
	Composer: (props: { notice?: unknown; blockedReason?: unknown }) => {
		shown = { notice: props.notice, blockedReason: props.blockedReason };
		return null;
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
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
	useStartThread: () => ({ mutateAsync: vi.fn() }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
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

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	shown = {};
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = (agent: HarnessStatus, quiet?: boolean) => {
	effective = agent;
	return act(async () =>
		root.render(
			<NewThread subject={{ kind: "none" }} branch={null} quiet={quiet} />,
		),
	);
};

describe("NewThread beside a panel that explains the agent (#1239 design round 3)", () => {
	it("shows the gate's warning when it is not quiet", async () => {
		await render(unconfirmed);
		expect(shown).toEqual({
			notice: "Codex: sign-in not checked. Check it in Settings, Agent.",
			blockedReason: undefined,
		});
	});

	it("drops the gate's warning when quiet", async () => {
		await render(unconfirmed, true);
		expect(shown).toEqual({ notice: undefined, blockedReason: undefined });
	});

	it("still blocks the send when quiet, with the gate's reason", async () => {
		await render(signedOut, true);
		expect(shown).toEqual({
			notice: undefined,
			blockedReason:
				"Codex is not signed in to its model provider. Run codex login in a terminal, then retry. Check it in Settings, Agent.",
		});
	});
});

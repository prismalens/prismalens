// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentRecovery } from "./AgentRecovery";

// A host terminal is open, so Sign in stages the login there.
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
}));
vi.mock("@/lib/terminal/store", () => ({
	terminalStore: { stage: vi.fn() },
	useTerminalState: (pick: (s: { hosts: number }) => unknown) =>
		pick({ hosts: 1 }),
}));

const checked = {
	at: "",
	outcome: "sign-in-needed",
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
const signedOut = {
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
	signIn: { command: "codex login" },
	providerSignIn: "signed-out",
	models: { source: "harness", asOf: "", entries: [] },
	checked,
} as HarnessStatus;
/** What the status read returns after the user signs in and checks again. */
const answering = {
	...signedOut,
	providerSignIn: "signed-in",
	checked: { ...checked, outcome: "answers-acp" },
} as HarnessStatus;

/** The agent list as the server last returned it; a check re-reads it. */
let listed: HarnessStatus[] = [];
const checks: unknown[] = [];

vi.mock("@/components/agent/agent-choice", async (orig) => ({
	...(await orig<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({ isLoading: false, harnesses: listed, models: {} }),
}));
vi.mock("@/lib/api/hooks", async (orig) => {
	const { useReducer: useRerender } = await import("react");
	return {
		...(await orig<typeof import("@/lib/api/hooks")>()),
		// A check re-reads the status: the next render sees the agent as the server now has it.
		useCheckHarness: () => {
			const [, reread] = useRerender((n: number) => n + 1, 0);
			return {
				isPending: false,
				mutate: (arg: unknown) => {
					checks.push(arg);
					listed = [answering];
					reread();
				},
			};
		},
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	listed = [signedOut];
	checks.length = 0;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("AgentRecovery's Check again (#1239 (e) Done when 2)", () => {
	it("turns Ready in place once the status read says the agent answers, with no sign-in left", () => {
		act(() =>
			root.render(
				<QueryClientProvider client={new QueryClient()}>
					<TooltipProvider>
						<AgentRecovery agentId="codex" onClose={() => undefined} />
					</TooltipProvider>
				</QueryClientProvider>,
			),
		);
		const before = [
			byId("agent-recovery")?.getAttribute("data-state"),
			byId("sign-in-codex")?.textContent,
		];
		act(() => byId("agent-recovery-check")?.click());
		expect([
			before,
			checks,
			byId("agent-recovery")?.getAttribute("data-state"),
			container.querySelector('[role="status"]')?.textContent,
			byId("sign-in-codex"),
		]).toEqual([
			["signIn", "Sign in"],
			[{ id: "codex" }],
			"ready",
			"Codex is ready. Ask it anything above.",
			null,
		]);
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentRecoveryView } from "./AgentRecovery";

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
const codex = {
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
	models: { source: "harness", asOf: "", entries: [] },
	checked,
} as HarnessStatus;

const SIGN_IN_HERE =
	"Sign in opens a terminal with its login; press Enter there, then check again.";
const RUN_IT = "Run this in a terminal, then check again.";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const render = (agent: HarnessStatus) =>
	act(() =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<TooltipProvider>
					<AgentRecoveryView
						agent={agent}
						ready={false}
						checking={false}
						onCheck={() => undefined}
						onClose={() => undefined}
					/>
				</TooltipProvider>
			</QueryClientProvider>,
		),
	);
const verdict = () =>
	container.querySelector('[data-testid="agent-recovery-verdict"]')
		?.textContent ?? "";
const tail = (sentence: string) => verdict().slice(-sentence.length);

describe("AgentRecoveryView beside its Sign in button (#1239 design round 3)", () => {
	it("says Sign in opens a terminal to press Enter in, and the button does not stretch", () => {
		render(codex);
		const button = container.querySelector<HTMLElement>(
			'[data-testid="sign-in-codex"]',
		);
		expect([
			tail(SIGN_IN_HERE),
			verdict().includes(RUN_IT),
			button?.textContent,
			button?.className.split(/\s+/).includes("flex-1"),
		]).toEqual([SIGN_IN_HERE, false, "Sign in", false]);
	});

	it("says to run the command when the agent has no sign-in to stage", () => {
		render({ ...codex, signIn: null });
		expect([tail(RUN_IT), verdict().includes(SIGN_IN_HERE)]).toEqual([
			RUN_IT,
			false,
		]);
	});

	it("says to run the command when the check found no sign-in needed", () => {
		render({ ...codex, checked: { ...checked, outcome: "answers-acp" } });
		expect([tail(RUN_IT), verdict().includes(SIGN_IN_HERE)]).toEqual([
			RUN_IT,
			false,
		]);
	});

	it("tells an unchecked agent to press Check now, with neither command sentence", () => {
		render({ ...codex, checked: null });
		expect([
			verdict(),
			container.querySelector('[data-testid="sign-in-codex"]'),
		]).toEqual([
			"Press Check now. If it asks for a sign-in, run this in a terminal, then check again. ",
			null,
		]);
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentRecoveryView } from "./AgentRecovery";

const base = {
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
	models: { source: "harness", asOf: "", entries: [] },
	checked: {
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
	},
} as HarnessStatus;

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let checks: number;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	checks = 0;
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const render = (agent: HarnessStatus, ready: boolean) =>
	act(() =>
		root.render(
			<TooltipProvider>
				<AgentRecoveryView
					agent={agent}
					ready={ready}
					checking={false}
					onCheck={() => {
						checks += 1;
					}}
					onClose={() => undefined}
				/>
			</TooltipProvider>,
		),
	);
const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("AgentRecoveryView (#1239 (e) Done when 2)", () => {
	it("shows a signed-out agent's sign-in command, and Check again calls the check", () => {
		render(base, false);
		expect(byId("agent-recovery")?.getAttribute("data-state")).toBe("signIn");
		expect(byId("agent-recovery-command")?.textContent).toContain(
			"codex login",
		);
		expect(byId("agent-recovery-check")?.textContent).toBe("Check again");
		act(() => byId("agent-recovery-check")?.click());
		expect(checks).toBe(1);
	});

	it("shows Ready in place, with no command left, when the view is handed ready", () => {
		render(base, false);
		render(base, true);
		expect(byId("agent-recovery")?.getAttribute("data-state")).toBe("ready");
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"Codex is ready.",
		);
		expect(byId("agent-recovery-command")).toBeNull();
	});

	it("shows the install command when the agent's binary is missing", () => {
		render({ ...base, installed: false, checked: null }, false);
		expect(byId("agent-recovery")?.getAttribute("data-state")).toBe("missing");
		expect(byId("agent-recovery-command")?.textContent).toContain(
			"npm i -g @openai/codex",
		);
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"Codex is not installed on this computer.",
		);
	});
});

describe("AgentRecoveryView copy (#1239 round 2)", () => {
	it("offers an unchecked agent the check and, for a sign-in, the command", () => {
		render({ ...base, checked: null }, false);
		expect(byId("agent-recovery-check")?.textContent).toBe("Check now");
		expect(byId("agent-recovery-command")?.textContent).toContain(
			"codex login",
		);
	});

	it("tells a signed-out agent to run the command, then check again", () => {
		render(base, false);
		expect(byId("agent-recovery")?.textContent).toContain(
			"Run this in a terminal, then check again.",
		);
	});

	it("labels Close as Close setup", () => {
		render(base, false);
		expect(byId("agent-recovery-close")?.getAttribute("aria-label")).toBe(
			"Close setup",
		);
	});
});

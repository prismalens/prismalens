// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentRecovery } from "./AgentRecovery";

const dialogOpen: boolean[] = [];
let listed: ((id: string) => void) | undefined;

vi.mock("@/components/agent/agent-choice", async (orig) => ({
	...(await orig<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({ isLoading: false, harnesses: [], models: {} }),
}));
vi.mock("@/lib/api/hooks", async (orig) => ({
	...(await orig<typeof import("@/lib/api/hooks")>()),
	useCheckHarness: () => ({ isPending: false, mutate: () => undefined }),
}));
vi.mock("@/components/settings/AddAgentDialog", async (orig) => ({
	...(await orig<typeof import("@/components/settings/AddAgentDialog")>()),
	AddAgentDialog: ({
		open,
		onListed,
	}: {
		open: boolean;
		onListed?: (id: string) => void;
	}) => {
		dialogOpen.push(open);
		listed = onListed;
		return null;
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let closes: number;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	closes = 0;
	dialogOpen.length = 0;
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("AgentRecovery with no agent (#1239 round 2)", () => {
	it("says no agent can run here, Set up an agent opens Add agent, and Close setup closes", () => {
		act(() =>
			root.render(
				<TooltipProvider>
					<AgentRecovery
						agentId={undefined}
						onClose={() => {
							closes += 1;
						}}
					/>
				</TooltipProvider>,
			),
		);
		expect(byId("agent-recovery")?.getAttribute("data-state")).toBe("none");
		expect(byId("agent-recovery")?.textContent).toContain(
			"No coding agent can run here yet.",
		);
		expect(byId("agent-recovery-set-up")?.textContent).toBe("Set up an agent");
		expect(dialogOpen.at(-1)).toBe(false);
		act(() => byId("agent-recovery-set-up")?.click());
		expect(dialogOpen.at(-1)).toBe(true);
		expect(byId("agent-recovery-close")?.getAttribute("aria-label")).toBe(
			"Close setup",
		);
		act(() => byId("agent-recovery-close")?.click());
		expect(closes).toBe(1);
	});

	it("passes the agent Add agent lists to onAgentAdded", () => {
		const added: string[] = [];
		act(() =>
			root.render(
				<TooltipProvider>
					<AgentRecovery
						agentId={undefined}
						onClose={() => undefined}
						onAgentAdded={(id) => added.push(id)}
					/>
				</TooltipProvider>,
			),
		);
		act(() => listed?.("codex"));
		expect(added).toEqual(["codex"]);
	});
});

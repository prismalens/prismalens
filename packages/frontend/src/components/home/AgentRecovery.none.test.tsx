// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentRecovery } from "./AgentRecovery";

/** The one agent Add agent lists, signed in and answering: picking it hands it back. */
const claude = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude-agent-acp",
	installed: true,
	runnable: true,
	tested: null,
	install: "npm i -g @anthropic-ai/claude-code",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "Run `claude login` in a terminal",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "claude",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: {
		at: "",
		outcome: "answers-acp",
		detail: "answers ACP",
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

/** What the composer's agent list holds, and whether PRISMALENS_HARNESS pins an agent. */
let listed: HarnessStatus[] = [];
let selection: { harness: string; pinnedBy?: string } | undefined;

vi.mock("@/components/agent/agent-choice", async (orig) => ({
	...(await orig<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({
		isLoading: false,
		harnesses: listed,
		models: {},
		selection,
	}),
}));
vi.mock("@/lib/api/hooks", async (orig) => ({
	...(await orig<typeof import("@/lib/api/hooks")>()),
	useCheckHarness: () => ({ isPending: false, mutate: () => undefined }),
	useHarnesses: () => ({
		data: { harnesses: [claude], selection: { harness: "claude-code" } },
		isLoading: false,
	}),
	useHarnessSettings: () => ({ data: {}, isLoading: false }),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-managed-agents", () => ({
	useManagedInstall: () => ({}),
}));
vi.mock("@/components/settings/use-about", () => ({
	useAbout: () => ({ data: undefined }),
}));
vi.mock("@/components/settings/AcpRegistrySearch", () => ({
	AcpRegistrySearch: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: () => null,
}));

const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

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
	listed = [];
	selection = undefined;
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const draw = (node: ReactNode) =>
	act(() =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<TooltipProvider>{node}</TooltipProvider>
			</QueryClientProvider>,
		),
	);
/** The open dialog's accessible name, or null with none open. */
const dialogName = () => {
	const d = document.body.querySelector('[role="dialog"]');
	const id = d?.getAttribute("aria-labelledby");
	return d ? (document.getElementById(id ?? "")?.textContent ?? "") : null;
};

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("AgentRecovery with no agent (#1239 round 2)", () => {
	it("says no agent can run here, Set up an agent opens Add agent, and Close setup closes", () => {
		draw(
			<AgentRecovery
				agentId={undefined}
				onClose={() => {
					closes += 1;
				}}
			/>,
		);
		expect(byId("agent-recovery")?.getAttribute("data-state")).toBe("none");
		expect(byId("agent-recovery")?.textContent).toContain(
			"No coding agent can run here yet.",
		);
		expect(byId("agent-recovery-set-up")?.textContent).toBe("Set up an agent");
		const before = dialogName();
		act(() => byId("agent-recovery-set-up")?.click());
		expect([before, dialogName()]).toEqual([null, "Add agent"]);
		expect(byId("agent-recovery-close")?.getAttribute("aria-label")).toBe(
			"Close setup",
		);
		act(() => byId("agent-recovery-close")?.click());
		expect(closes).toBe(1);
	});

	it("passes the agent Add agent lists to onAgentAdded", () => {
		const added: string[] = [];
		draw(
			<AgentRecovery
				agentId={undefined}
				onClose={() => undefined}
				onAgentAdded={(id) => added.push(id)}
			/>,
		);
		act(() => byId("agent-recovery-set-up")?.click());
		act(() =>
			document.body
				.querySelector<HTMLElement>(
					'[data-testid="add-agent-tile-claude-code"]',
				)
				?.click(),
		);
		expect(added).toEqual(["claude-code"]);
	});
});

describe("AgentRecovery for an agent that is Off (#1239)", () => {
	const off = {
		...claude,
		off: true,
		checked: { ...claude.checked, outcome: "sign-in-needed" },
	} as HarnessStatus;

	it("shows the no-agent view with Set up an agent, never a sign-in, for an Off agent", () => {
		listed = [off];
		draw(<AgentRecovery agentId="claude-code" onClose={() => undefined} />);
		expect([
			byId("agent-recovery")?.getAttribute("data-state"),
			byId("agent-recovery-set-up")?.textContent,
			byId("agent-recovery")?.textContent?.includes("sign-in"),
			byId("agent-recovery-command"),
		]).toEqual(["none", "Set up an agent", false, null]);
	});

	it("keeps an env-pinned Off agent's own sign-in recovery, since the server still runs it", () => {
		listed = [off];
		selection = { harness: "claude-code", pinnedBy: "env" };
		draw(<AgentRecovery agentId="claude-code" onClose={() => undefined} />);
		expect([
			byId("agent-recovery")?.getAttribute("data-state"),
			byId("agent-recovery-set-up"),
		]).toEqual(["signIn", null]);
	});
});

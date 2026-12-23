// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HarnessStatus,
	LoadedItem,
	AgentLoadout as Loadout,
	SharedSet,
} from "@prismalens/contracts";
import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { AgentLoadout, AgentLoadoutView } from "./AgentLoadout";

const loadoutCalls: { input: unknown; enabled: boolean }[] = [];
const membershipSpy = vi.fn();
let mockLoadout: Loadout | undefined;
let mockSet: SharedSet | undefined;
let mockSearch: { repositoryId?: string } = {};
let mockReposFailure: RepositoriesFailure | null = null;

vi.mock("@/lib/api/hooks/use-agent-setup-orpc", () => ({
	useAgentLoadout: (input: unknown, enabled: boolean) => {
		loadoutCalls.push({ input, enabled });
		return { data: enabled ? mockLoadout : undefined, isError: false };
	},
	useSharedSet: () => ({ data: mockSet }),
	useSetSharedMembership: () => ({ mutate: membershipSpy, isPending: false }),
}));

vi.mock("@/lib/api/hooks/use-repositories-orpc", () => {
	const useRepositories = () => ({
		isLoading: false,
		isPending: false,
		failure: mockReposFailure,
		settled: true,
		data: {
			data: [
				{
					id: "r-1",
					fullName: "acme/api",
					updatedAt: "2026-11-20T10:00:00.000Z",
				},
				{
					id: "r-2",
					fullName: "acme/web",
					updatedAt: "2026-11-25T10:00:00.000Z",
				},
			],
		},
	});
	return { useRepositories, useAllRepositories: useRepositories };
});

vi.mock("@tanstack/react-router", () => ({
	useSearch: ({ select }: { select: (s: typeof mockSearch) => unknown }) =>
		select(mockSearch),
	Link: ({
		children,
		to,
		params,
		...rest
	}: {
		children: React.ReactNode;
		to: string;
		params?: { id: string };
	}) => (
		<a href={to.replace("$id", params?.id ?? "")} {...rest}>
			{children}
		</a>
	),
}));

vi.mock("@/components/ui/select", async () => {
	const R = await import("react");
	const Ctx = R.createContext<{
		value?: string;
		onValueChange?: (v: string) => void;
	}>({});
	return {
		Select: ({
			value,
			onValueChange,
			children,
		}: {
			value?: string;
			onValueChange?: (v: string) => void;
			children: React.ReactNode;
		}) => (
			<Ctx.Provider value={{ value, onValueChange }}>{children}</Ctx.Provider>
		),
		SelectTrigger: () => null,
		SelectValue: () => null,
		SelectContent: ({ children }: { children: React.ReactNode }) => (
			<div data-testid="stub-select">{children}</div>
		),
		SelectItem: ({
			value,
			children,
		}: {
			value: string;
			children: React.ReactNode;
		}) => {
			const c = R.useContext(Ctx);
			return (
				<button
					type="button"
					aria-pressed={c.value === value}
					data-testid={`stub-option-${value}`}
					onClick={() => c.onValueChange?.(value)}
				>
					{children}
				</button>
			);
		},
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse("2026-11-26T12:00:00.000Z");

const item = (over: Partial<LoadedItem> & Pick<LoadedItem, "kind" | "name">) =>
	({
		scope: "global",
		path: null,
		disk: true,
		reported: null,
		state: "found",
		...over,
	}) as LoadedItem;

const ITEMS: LoadedItem[] = [
	item({
		kind: "instructions",
		name: "CLAUDE.md",
		path: "~/.claude/CLAUDE.md",
		reported: "2026-11-26T10:00:00.000Z",
		state: "loads",
	}),
	item({
		kind: "mcp",
		name: "github",
		scope: "repo",
		path: "<repo>/.mcp.json",
		state: "in-project",
	}),
	item({
		kind: "mcp",
		name: "pl-docs",
		scope: "prismalens",
		disk: false,
		state: "not-sent",
		note: "Not sent: no HTTP",
	}),
	item({
		kind: "hook",
		name: "pre-tool",
		path: "~/.claude/settings.json",
		state: "failed",
	}),
	item({ kind: "plugin", name: "lint", state: "off" }),
];

const loadout = (over: Partial<Loadout> = {}): Loadout => ({
	agent: "claude-code",
	repositoryId: null,
	profile: "own",
	readAt: "2026-11-26T12:00:00.000Z",
	readable: true,
	report: null,
	staleReport: null,
	items: ITEMS,
	...over,
});

const agent = {
	id: "claude-code",
	label: "Claude Code",
	installed: true,
} as HarnessStatus;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	loadoutCalls.length = 0;
	mockSearch = {};
	mockReposFailure = null;
	membershipSpy.mockClear();
	mockLoadout = loadout();
	mockSet = {
		decided: null,
		instructions: "",
		instructionsFor: [],
		revision: "r0",
		servers: [],
		unreadable: false,
		signIn: false,
	};
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = async (node: React.ReactNode) => {
	await act(async () => root.render(node));
};
const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null | undefined) => el?.textContent ?? null;

describe("AgentLoadoutView", () => {
	it("puts each item in its kind's group with its path, how it is known and its state word", async () => {
		await render(<AgentLoadoutView loadout={loadout()} now={NOW} />);
		const row = (id: string) => byId(`loadout-item-${id}`);
		const claude = row("instructions-global-CLAUDE.md");
		expect(byId("loadout-group-instructions")?.contains(claude ?? null)).toBe(
			true,
		);
		expect(text(claude?.querySelector(".font-mono"))).toBe(
			"~/.claude/CLAUDE.md",
		);
		expect(
			text(claude?.querySelector('[data-testid="loadout-via-disk"]')),
		).toBe("On disk");
		expect(
			text(claude?.querySelector('[data-testid="loadout-via-reported"]')),
		).toBe("Reported 2h ago");
		expect(text(claude?.querySelector('[data-testid="loadout-state"]'))).toBe(
			"Loads",
		);

		const github = row("mcp-repo-github");
		expect(byId("loadout-group-mcp")?.contains(github ?? null)).toBe(true);
		expect(
			text(github?.querySelector('[data-testid="loadout-via-disk"]')),
		).toBe("On disk");
		expect(
			github?.querySelector('[data-testid="loadout-via-reported"]'),
		).toBeNull();
		expect(text(github?.querySelector('[data-testid="loadout-state"]'))).toBe(
			"In this project",
		);

		const docs = row("mcp-prismalens-pl-docs");
		expect(docs?.querySelectorAll('[data-testid^="loadout-via-"]').length).toBe(
			0,
		);
		expect(text(docs?.querySelector('[data-testid="loadout-state"]'))).toBe(
			"Not sent: no HTTP",
		);
		expect(
			text(
				row("hook-global-pre-tool")?.querySelector(
					'[data-testid="loadout-state"]',
				),
			),
		).toBe("Could not read");
		expect(
			text(
				row("plugin-global-lint")?.querySelector(
					'[data-testid="loadout-state"]',
				),
			),
		).toBe("Off");
		expect(text(byId("loadout-group-skill")?.querySelector("p"))).toBe(
			"None found",
		);
		expect(
			[...container.querySelectorAll("section h3")].map((h) => h.textContent),
		).toEqual([
			"Instructions1",
			"Plugins1",
			"Skills0",
			"MCP servers2",
			"Hooks1",
		]);
	});

	it("shows Not readable for this agent in every group when PrismaLens has no layout for it", async () => {
		await render(
			<AgentLoadoutView
				loadout={loadout({ readable: false, items: [] })}
				now={NOW}
			/>,
		);
		const groups = [...container.querySelectorAll("section")];
		expect(groups.map((g) => text(g.querySelector("p")))).toEqual([
			"Not readable for this agent",
			"Not readable for this agent",
			"Not readable for this agent",
			"Not readable for this agent",
			"Not readable for this agent",
		]);
	});

	it.each([
		["a readable", true, ITEMS],
		["an unreadable", false, []],
	])(
		"shows the failed PrismaLens set row and its note exactly once on %s disk layout",
		async (_case, readable, disk) => {
			const failed = item({
				kind: "mcp",
				name: "PrismaLens set",
				scope: "prismalens",
				disk: false,
				state: "failed",
				note: "Can't be read by this version",
			});
			await render(
				<AgentLoadoutView
					loadout={loadout({ readable, items: [...disk, failed] })}
					now={NOW}
				/>,
			);
			const rows = container.querySelectorAll(
				'[data-testid="loadout-item-mcp-prismalens-PrismaLens set"]',
			);
			expect([
				rows.length,
				byId("loadout-group-mcp")?.contains(rows[0] ?? null),
				rows[0]?.textContent?.includes("PrismaLens set"),
				rows[0]?.textContent?.includes("Can't be read by this version"),
				container.textContent?.split("Can't be read by this version").length,
				rows[0]
					?.querySelector('[data-testid="loadout-state"]')
					?.getAttribute("data-state"),
			]).toEqual([1, true, true, true, 2, "failed"]);
		},
	);

	it("puts the report's time and a link to its thread under the heading", async () => {
		await render(
			<AgentLoadoutView
				loadout={loadout({
					report: { at: "2026-11-26T09:00:00.000Z", threadId: "t-1" },
					staleReport: { at: "2026-11-25T09:00:00.000Z", threadId: "t-0" },
				})}
				now={NOW}
			/>,
		);
		const line = byId("loadout-report");
		expect(text(line?.querySelector("time"))).toBe("Reported 3h ago");
		expect(line?.querySelector("a")?.getAttribute("href")).toBe("/threads/t-1");
		expect(text(line?.querySelector("a"))).toBe("Open thread");
		expect(byId("loadout-stale")).toBeNull();
	});

	it("links Last run had a different setup to that run's thread when no report matches", async () => {
		await render(
			<AgentLoadoutView
				loadout={loadout({
					staleReport: { at: "2026-11-25T09:00:00.000Z", threadId: "t-0" },
				})}
				now={NOW}
			/>,
		);
		const link = byId("loadout-stale")?.querySelector("a");
		expect(text(link)).toBe("Last run had a different setup");
		expect(link?.getAttribute("href")).toBe("/threads/t-0");
		expect(byId("loadout-report")).toBeNull();
	});

	it("notes a clean profile under the heading", async () => {
		await render(
			<AgentLoadoutView loadout={loadout({ profile: "clean" })} now={NOW} />,
		);
		expect(text(byId("loadout-profile"))).toBe(
			"Clean profile. Skips your hooks and plugins.",
		);
	});
});

const open = async () => {
	const details = byId("agent-loadout") as HTMLDetailsElement;
	await act(async () => {
		details.open = true;
		details.dispatchEvent(new Event("toggle"));
	});
};

describe("AgentLoadout", () => {
	it("reads nothing while folded, then reads the most recently changed project once opened", async () => {
		await render(<AgentLoadout agent={agent} />);
		expect(text(byId("agent-loadout")?.querySelector("summary"))).toBe(
			"What loads",
		);
		expect(loadoutCalls).toEqual([]);
		await open();
		expect(loadoutCalls.at(-1)).toEqual({
			input: { id: "claude-code", repositoryId: "r-2" },
			enabled: true,
		});
		expect(byId("agent-loadout-view")).not.toBeNull();
	});

	it("starts on the project the settings link names, over a more recent one", async () => {
		mockSearch = { repositoryId: "r-1" };
		await render(<AgentLoadout agent={agent} />);
		await open();
		expect(byId("stub-option-r-1")?.getAttribute("aria-pressed")).toBe("true");
		expect(loadoutCalls.at(-1)).toEqual({
			input: { id: "claude-code", repositoryId: "r-1" },
			enabled: true,
		});
	});

	it("falls back to the most recently changed project when the link names an unknown one", async () => {
		mockSearch = { repositoryId: "r-gone" };
		await render(<AgentLoadout agent={agent} />);
		await open();
		expect(byId("stub-option-r-2")?.getAttribute("aria-pressed")).toBe("true");
		expect(loadoutCalls.at(-1)).toEqual({
			input: { id: "claude-code", repositoryId: "r-2" },
			enabled: true,
		});
	});

	it("reads the agent's global loadout when Global is picked", async () => {
		await render(<AgentLoadout agent={agent} />);
		await open();
		expect(byId("stub-option-r-2")?.getAttribute("aria-pressed")).toBe("true");
		await act(async () => byId("stub-option-global")?.click());
		expect(byId("stub-option-global")?.getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(loadoutCalls.at(-1)).toEqual({
			input: { id: "claude-code" },
			enabled: true,
		});
	});

	it("labels the shared tools switch from agent.useSharedSet and sends this agent's membership", async () => {
		await render(<AgentLoadout agent={agent} />);
		await open();
		const row = byId("agent-use-shared-set");
		expect(text(row?.querySelector("label"))).toBe(
			"Use shared tools and instructions",
		);
		const sw = byId("agent-use-shared-set-switch");
		expect(sw?.getAttribute("aria-checked")).toBe("false");
		await act(async () => sw?.click());
		expect(membershipSpy).toHaveBeenCalledTimes(1);
		expect(membershipSpy).toHaveBeenCalledWith({
			id: "claude-code",
			member: true,
		});
	});

	it("offers no membership change when the stored set can't be read", async () => {
		mockSet = { ...(mockSet as SharedSet), unreadable: true };
		await render(<AgentLoadout agent={agent} />);
		await open();
		const sw = byId("agent-use-shared-set-switch") as HTMLButtonElement | null;
		await act(async () => sw?.click());
		expect([
			byId("agent-loadout-view") !== null,
			sw === null || sw.disabled,
			membershipSpy.mock.calls,
		]).toEqual([true, true, []]);
	});

	it("shows Couldn't load every project. with Retry when the project list has a partial failure", async () => {
		const retry = vi.fn();
		mockReposFailure = {
			error: new Error("page 2 failed"),
			partial: true,
			retry,
		};
		await render(<AgentLoadout agent={agent} />);
		await open();
		const problem = byId("state-problem");
		expect(problem?.textContent).toBe("Couldn't load every project.Retry");
		await act(async () => problem?.querySelector("button")?.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});
});

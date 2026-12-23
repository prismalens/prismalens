// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SharedMcpServerView, SharedSet } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { ToolsSettings } from "./ToolsSettings";

const navigate = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useRouter: () => ({
		state: { location: { href: "/", pathname: "/" } },
		subscribe: () => () => {},
		navigate: () => Promise.resolve(),
	}),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

const HARNESSES = [
	{ id: "claude-code", label: "Claude Code", installed: true },
	{ id: "codex", label: "Codex", installed: true },
	{ id: "opencode", label: "OpenCode", installed: true },
	{ id: "cursor", label: "Cursor", installed: false },
];
const docs: SharedMcpServerView = {
	name: "docs",
	transport: "stdio",
	command: "node",
	argCount: 1,
	host: null,
	valueNames: [],
	missingValues: [],
	recipients: ["claude-code"],
	changedInSource: false,
	fromAgent: "codex",
	fromSource: null,
};

const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 200 && !ready(); i++) await settle();
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
const switchFor = (id: string) =>
	tid(`tool-agent-${id}`)?.querySelector<HTMLElement>("[role=switch]");
const press = async (el: Element | null | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => (el as HTMLElement).click());
	await settle();
};
const checked = () =>
	["claude-code", "codex", "opencode"].map((id) =>
		switchFor(id)?.getAttribute("aria-checked"),
	);

async function page(name: string, api: ApiMap = {}) {
	let server = docs;
	const app = await renderWithApp(<ToolsSettings server={name} />, {
		api: {
			"operator.whoami": { via: "token", scopes: ["admin:access"] },
			"settings.harnesses.getSettings": { canEditRuntime: true },
			"settings.harnesses.getHarnesses": {
				harnesses: HARNESSES,
				instances: [],
				selection: { harness: null },
			},
			"settings.agentSetup.sharedSet": (): SharedSet => ({
				decided: "shared",
				instructions: "",
				instructionsFor: [],
				revision: "r1",
				unreadable: false,
				signIn: false,
				servers: [server],
			}),
			"settings.agentSetup.sharedSources": [],
			...api,
		},
	});
	await until(() => tid("tool-detail") !== null);
	await settle();
	return {
		app,
		save: (recipients: string[]) => {
			server = { ...server, recipients };
			return server;
		},
	};
}

describe("a shared server's page", () => {
	it("names the server, what it runs, where it was copied from, and has a switch per installed agent", async () => {
		await page("docs");
		expect(tid("tool-detail-title")?.textContent).toBe("docs");
		expect(tid("tool-detail")?.textContent).toContain(
			"node, 1 argument · Copied from Codex",
		);
		expect(checked()).toEqual(["true", "false", "false"]);
		expect(tid("tool-agent-cursor")).toBeNull();
	});

	it("keeps every quick press: each save sends the whole list, built on the one still saving", async () => {
		const sent: unknown[] = [];
		let land: () => void = () => {};
		const held = new Promise<void>((r) => {
			land = r;
		});
		const shown = await page("docs", {
			"settings.toolServers.setAgents": async (req: ApiRequest) => {
				const body = req.body as { agents: string[] };
				sent.push(body);
				await held;
				return shown.save(body.agents);
			},
		});
		await press(switchFor("codex"));
		await press(switchFor("opencode"));
		expect(sent).toEqual([
			{ name: "docs", agents: ["claude-code", "codex"] },
			{ name: "docs", agents: ["claude-code", "codex", "opencode"] },
		]);
		expect(checked()).toEqual(["true", "true", "true"]);
		await act(async () => land());
		await settle();
		expect(checked()).toEqual(["true", "true", "true"]);
	});

	it("shows a failed save", async () => {
		await page("docs", {
			"settings.toolServers.setAgents": () => {
				throw new Error("The host refused this change");
			},
		});
		await press(switchFor("codex"));
		await until(() => document.querySelector("[role=alert]") !== null);
		expect(document.querySelector("[role=alert]")?.textContent).toContain(
			"The host refused this change",
		);
		expect(checked()).toEqual(["true", "false", "false"]);
	});

	it("asks before Remove, then removes it and goes back to Tools", async () => {
		const removed: unknown[] = [];
		navigate.mockClear();
		await page("docs", {
			"settings.agentSetup.removeSharedServer": (req: ApiRequest) => {
				removed.push({ ...req.params, ...req.query, ...(req.body as object) });
				return {
					decided: "shared",
					instructions: "",
					instructionsFor: [],
					revision: "r2",
					unreadable: false,
					signIn: false,
					servers: [],
				};
			},
		});
		await press(tid("tool-remove"));
		const dialog = document.querySelector("[role=alertdialog]");
		expect(dialog?.textContent).toContain("Remove docs?");
		expect(removed).toEqual([]);
		await press(
			[...(dialog?.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent === "Remove",
			),
		);
		expect(removed).toEqual([{ name: "docs" }]);
		expect(navigate.mock.calls).toEqual([
			[{ to: "/settings", search: { tab: "tools" } }],
		]);
	});

	const DEFINITION = "settings.toolServers.definition";
	const shownDef = {
		type: "stdio",
		command: "node",
		args: ["server.js", { value: "ARG_1" }],
		env: [],
	};

	it("reads the command only on Show command, keeps a secret argument as dots, and drops it on Hide", async () => {
		const asked: unknown[] = [];
		const { app } = await page("docs", {
			[DEFINITION]: (req: ApiRequest) => {
				asked.push(req.body);
				return shownDef;
			},
		});
		expect(tid("tool-show")?.textContent).toBe("Show command");
		expect([asked, tid("tool-definition")]).toEqual([[], null]);
		await press(tid("tool-show"));
		await until(() => tid("tool-definition") !== null);
		expect(asked).toEqual([{ name: "docs" }]);
		expect(tid("tool-definition")?.textContent).toBe("node server.js ••••••");
		await press(tid("tool-show"));
		expect(tid("tool-definition")).toBeNull();
		expect(
			app.queryClient
				.getQueryCache()
				.getAll()
				.filter((q) => JSON.stringify(q.queryKey).includes("definition"))
				.map((q) => q.state.data),
		).toEqual([]);
	});

	it("calls it the address for a server reached by one", async () => {
		await page("docs", {
			"settings.agentSetup.sharedSet": {
				decided: "shared",
				instructions: "",
				instructionsFor: [],
				revision: "r1",
				unreadable: false,
				signIn: false,
				servers: [
					{
						...docs,
						transport: "http",
						command: null,
						argCount: 0,
						host: "mcp.example.com",
					},
				],
			},
		});
		expect(tid("tool-show")?.textContent).toBe("Show address");
	});

	it("has no Show command off the computer running PrismaLens", async () => {
		await page("docs", {
			"operator.whoami": { via: "token", scopes: [] },
		});
		expect([tid("tool-remove") !== null, tid("tool-show")]).toEqual([
			true,
			null,
		]);
	});

	it("says a server it doesn't have isn't there", async () => {
		await page("nope");
		expect(tid("tool-detail")?.textContent).toContain(
			"You have no tool named nope.",
		);
		expect(tid("tool-agents")).toBeNull();
	});
});

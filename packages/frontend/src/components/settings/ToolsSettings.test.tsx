// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SharedMcpServerView, SharedSet } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { ToolsSettings } from "./ToolsSettings";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => () => Promise.resolve(),
	useRouter: () => ({
		state: { location: { href: "/", pathname: "/" } },
		subscribe: () => () => {},
		navigate: () => Promise.resolve(),
	}),
	Link: ({
		children,
		to,
		search,
		...rest
	}: {
		children: ReactNode;
		to: string;
		search?: Record<string, string>;
	}) => (
		<a href={`${to}?${new URLSearchParams(search).toString()}`} {...rest}>
			{children}
		</a>
	),
}));

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

const agent = (id: string, label: string, installed = true) => ({
	id,
	label,
	installed,
});
const HARNESSES = [
	agent("claude-code", "Claude Code"),
	agent("codex", "Codex"),
	agent("opencode", "OpenCode", false),
];
const server = (over: Partial<SharedMcpServerView>): SharedMcpServerView => ({
	name: "docs",
	transport: "stdio",
	command: "node",
	argCount: 2,
	host: null,
	valueNames: [],
	missingValues: [],
	recipients: ["claude-code"],
	changedInSource: false,
	fromAgent: null,
	fromSource: null,
	...over,
});
const setOf = (
	servers: SharedMcpServerView[],
	over: Partial<SharedSet> = {},
): SharedSet => ({
	decided: "shared",
	instructions: "",
	instructionsFor: [],
	revision: "r1",
	unreadable: false,
	signIn: false,
	servers,
	...over,
});
const source = (key: string, over: object = {}) => ({
	agent: "codex",
	path: "~/.codex/config.toml",
	key,
	transport: "http",
	...over,
});

const host = window.location.href;
afterEach(() => {
	(
		window as unknown as { happyDOM: { setURL(u: string): void } }
	).happyDOM.setURL(host);
});

const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => tid(id)?.textContent ?? null;
const press = async (id: string) => {
	const el = tid(id);
	if (!el) throw new Error(`no ${id}`);
	await act(async () => el.click());
};
const type = (id: string, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(tid(id), value);
		tid(id)?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 200 && !ready(); i++) await settle();
	if (!ready()) throw new Error(`never ready: ${ready}`);
};

async function page(
	set: SharedSet,
	{
		sources = [] as unknown,
		scopes = ["admin:access"],
		api = {} as ApiMap,
		/** The agents' own servers never answer on their own, so their bars stay. */
		held = false,
	} = {},
) {
	const app = await renderWithApp(<ToolsSettings />, {
		api: {
			"operator.whoami": { via: "token", scopes },
			"settings.harnesses.getSettings": { canEditRuntime: true },
			"settings.harnesses.getHarnesses": {
				harnesses: HARNESSES,
				instances: [],
				selection: { harness: null },
			},
			"settings.agentSetup.sharedSet": set,
			"settings.agentSetup.sharedSources": sources as object,
			...api,
		},
	});
	await until(
		() =>
			app.calls.includes("operator.whoami") &&
			app.calls.includes("settings.harnesses.getHarnesses") &&
			(held ? tid("tools-page") !== null : tid("state-loading") === null),
	);
	await settle();
	return app;
}

describe("Settings → Tools rows", () => {
	it("says what each server is and who gets it, and links to its page", async () => {
		await page(
			setOf([
				server({}),
				server({
					name: "tickets",
					transport: "http",
					command: null,
					argCount: 0,
					host: "mcp.example.com",
					recipients: ["claude-code", "codex"],
				}),
				server({ name: "idle", argCount: 0, recipients: [] }),
			]),
		);
		expect(text("tool-docs")).toContain("node, 2 arguments · Claude Code");
		expect(text("tool-tickets")).toContain("mcp.example.com · All agents");
		expect(text("tool-idle")).toContain("node · No agents");
		expect(tid("tool-docs")?.querySelector("a")?.getAttribute("href")).toBe(
			"/settings?tab=tools&server=docs",
		);
	});

	it("marks a server that needs values or changed in its agent, and Add values and Copy again open the entry it was copied from", async () => {
		const read: unknown[] = [];
		await page(
			setOf([
				server({
					missingValues: ["DOCS_TOKEN"],
					fromAgent: "codex",
					fromSource: source("Docs"),
				}),
				server({
					name: "tickets",
					changedInSource: true,
					fromAgent: "codex",
					fromSource: source("knowledge"),
				}),
			]),
			{
				sources: [source("tickets"), source("Docs"), source("knowledge")],
				api: {
					"settings.agentSetup.previewSharedServer": (req: ApiRequest) => {
						read.push((req.body as { key: string }).key);
						return preview;
					},
				},
			},
		);
		expect(text("tool-needs-values")).toBe("Needs values");
		expect(text("tool-changed")).toBe("Changed in Codex");
		expect(
			[...document.querySelectorAll("[data-testid=tool-copy-again]")].map((b) =>
				b.getAttribute("aria-label"),
			),
		).toEqual(["Add values for docs", "Copy again: tickets"]);
		await act(async () =>
			tid("tool-tickets")
				?.querySelector<HTMLElement>("[data-testid=tool-copy-again]")
				?.click(),
		);
		await until(() => read.length > 0);
		expect(read).toEqual(["knowledge"]);
	});

	it("offers no Copy again until the agents' own servers are read", async () => {
		let land: () => void = () => {};
		const held = new Promise<void>((r) => {
			land = r;
		});
		await page(
			setOf([
				server({
					name: "tickets",
					changedInSource: true,
					fromAgent: "codex",
					fromSource: source("tickets"),
				}),
			]),
			{
				sources: async () => {
					await held;
					return [source("tickets")];
				},
				held: true,
			},
		);
		expect(tid("state-loading")).not.toBeNull();
		expect(tid("tool-copy-again")).toBeNull();
		await act(async () => land());
		await until(() => tid("tool-copy-again") !== null);
		expect(tid("tool-copy-again")?.getAttribute("aria-label")).toBe(
			"Copy again: tickets",
		);
	});

	it("lists only the agents' own servers not yet shared, with no Share for the older SSE kind", async () => {
		await page(
			setOf([server({ fromAgent: "codex", fromSource: source("Docs") })]),
			{
				sources: [
					source("Docs"),
					source("wiki"),
					source("old", { transport: "sse" }),
				],
			},
		);
		expect(tid("tool-own-codex-Docs")).toBeNull();
		expect(
			tid("tool-own-codex-wiki")?.querySelector("button")?.textContent,
		).toBe("Share");
		expect(text("tool-own-codex-old")).toContain(
			"Codex · Older kind (SSE), can't be shared",
		);
		expect(tid("tool-own-codex-old")?.querySelector("button")).toBeNull();
	});

	it("Share opens that entry and approves it for the agents left ticked", async () => {
		const approved: unknown[] = [];
		await page(setOf([]), {
			sources: [source("Docs")],
			api: {
				"settings.agentSetup.previewSharedServer": preview,
				"settings.agentSetup.approveSharedServer": (req: ApiRequest) => {
					approved.push(req.body);
					return setOf([server({})]);
				},
			},
		});
		await press("tool-share");
		await until(() => tid("share-recipient-codex") !== null);
		await press("share-recipient-codex");
		await press("share-approve");
		await until(() => approved.length > 0);
		expect(approved).toEqual([
			{
				name: "docs",
				def: {
					type: "stdio",
					command: "node",
					args: [],
					env: [],
				},
				values: {},
				recipients: ["claude-code"],
				from: {
					agent: "codex",
					path: "~/.codex/config.toml",
					key: "Docs",
					revision: "rev-1",
				},
			},
		]);
	});

	it("says it has no shared tools and offers to add one", async () => {
		await page(setOf([]));
		expect(text("tools-none")).toContain("No shared tools yet");
		expect(text("tools-add")).toBe("Add an MCP server");
	});

	it("says once that this version can't read the tools, and offers nothing to add or share", async () => {
		await page(setOf([], { unreadable: true }), { sources: [source("wiki")] });
		expect(
			document.body.textContent?.split("This version can't read your tools."),
		).toHaveLength(2);
		expect([tid("tools-add"), tid("tool-share"), tid("tools-none")]).toEqual([
			null,
			null,
			null,
		]);
	});

	it.each([
		["a device that doesn't manage pairing", [] as string[], null],
		[
			"a browser on another address",
			["admin:access"],
			"http://192.168.1.20/settings",
		],
	])("shows no add field or Share on %s", async (_who, scopes, url) => {
		if (url)
			(
				window as unknown as { happyDOM: { setURL(u: string): void } }
			).happyDOM.setURL(url);
		await page(setOf([server({})]), { scopes, sources: [source("wiki")] });
		expect(text("tools-host-only")).toBe(
			"Add and share servers on the computer running PrismaLens.",
		);
		expect([
			tid("tools-add"),
			tid("tools-add-line"),
			tid("tool-share"),
		]).toEqual([null, null, null]);
	});
});

const preview = {
	source: { agent: "codex", path: "~/.codex/config.toml", key: "Docs" },
	transport: "stdio",
	command: "node",
	args: [],
	origin: null,
	hasPath: false,
	removed: [],
	env: [],
	headers: [],
	revision: "rev-1",
};

describe("adding an MCP server", () => {
	const adding = async (servers: SharedMcpServerView[] = []) => {
		const approved: unknown[] = [];
		await page(setOf(servers), {
			api: {
				"settings.agentSetup.approveSharedServer": (req: ApiRequest) => {
					approved.push(req.body);
					return setOf(servers);
				},
			},
		});
		await press("tools-add");
		return approved;
	};
	const name = () => (tid("tools-add-name") as HTMLInputElement).value;

	it("names an address from its host, says what was removed, and adds it for every installed agent", async () => {
		const approved = await adding();
		await type("tools-add-line", "https://mcp.linear.app/mcp?key=1");
		expect(name()).toBe("linear");
		expect(text("tools-add-says")).toBe(
			"Works if the service needs no key or sign-in.Removed from the URL: query",
		);
		await press("tools-add-submit");
		await until(() => approved.length > 0);
		expect(approved).toEqual([
			{
				name: "linear",
				def: {
					type: "http",
					url: "https://mcp.linear.app/mcp",
					query: [],
					headers: [],
				},
				values: {},
				recipients: ["claude-code", "codex"],
				from: null,
			},
		]);
	});

	it("offers no Add while the installed agents load, then sends a server added at once to every one", async () => {
		let land: () => void = () => {};
		const loading = new Promise<void>((r) => {
			land = r;
		});
		const approved: unknown[] = [];
		await renderWithApp(<ToolsSettings />, {
			api: {
				"operator.whoami": { via: "token", scopes: ["admin:access"] },
				"settings.harnesses.getSettings": { canEditRuntime: true },
				"settings.harnesses.getHarnesses": async () => {
					await loading;
					return {
						harnesses: HARNESSES,
						instances: [],
						selection: { harness: null },
					};
				},
				"settings.agentSetup.sharedSet": setOf([]),
				"settings.agentSetup.sharedSources": [],
				"settings.agentSetup.approveSharedServer": (req: ApiRequest) => {
					approved.push(req.body);
					return setOf([]);
				},
			},
		});
		await settle();
		await settle();
		expect([tid("tools-add"), tid("tools-add-line")]).toEqual([null, null]);
		await act(async () => land());
		await until(() => tid("tools-add") !== null);
		await press("tools-add");
		await type("tools-add-line", "https://mcp.example.com/mcp");
		await press("tools-add-submit");
		await until(() => approved.length > 0);
		expect(
			approved.map((a) => (a as { recipients: string[] }).recipients),
		).toEqual([["claude-code", "codex"]]);
	});

	it("says a command runs as the person, and adds it under the next free name", async () => {
		const approved = await adding([server({ name: "files" })]);
		await type("tools-add-line", "npx -y @scope/server-files");
		expect(name()).toBe("files-2");
		expect(text("tools-add-says")).toBe("Runs on this computer, as you.");
		await press("tools-add-submit");
		await until(() => approved.length > 0);
		expect(approved).toEqual([
			{
				name: "files-2",
				def: {
					type: "stdio",
					command: "npx",
					args: ["-y", "@scope/server-files"],
					env: [],
				},
				values: {},
				recipients: ["claude-code", "codex"],
				from: null,
			},
		]);
	});

	it("explains a taken name and keeps Add off", async () => {
		await adding([server({ name: "files" })]);
		await type("tools-add-line", "server.exe");
		await type("tools-add-name", "files");
		expect([
			text("tools-add-says"),
			(tid("tools-add-submit") as HTMLButtonElement).disabled,
		]).toEqual(["You already have files.", true]);
	});
});

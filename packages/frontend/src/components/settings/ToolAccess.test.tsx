// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	SharedMcpServerView,
	SharedSet,
	ToolServerCan,
	ToolServerExtras,
} from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyChange, forgetStreamCursor } from "@/lib/api/live-stream";
import { validateSettingsSearch } from "@/routes/_authenticated/settings/route";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { ToolsSettings } from "./ToolsSettings";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Outlet: () => null,
	redirect: () => null,
	useNavigate: () => () => Promise.resolve(),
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

afterEach(() => {
	vi.restoreAllMocks();
});

const extras = (
	name: string,
	over: Partial<ToolServerExtras> = {},
): ToolServerExtras => ({
	revision: `rev-${name}`,
	state: "ready",
	since: null,
	problem: null,
	ways: ["sign-in", "client-id", "key"],
	client: null,
	returnAddress: `https://pl.example.com/api/mcp/sign-in/${name}/return`,
	signsInAt: null,
	moreAccess: null,
	network: [],
	unattended: null,
	tools: null,
	...over,
});
const plain = (
	name: string,
	over: Partial<SharedMcpServerView> = {},
): SharedMcpServerView => ({
	name,
	transport: "http",
	command: null,
	argCount: 0,
	host: `${name}.example.com`,
	valueNames: [],
	missingValues: [],
	recipients: ["claude-code"],
	changedInSource: false,
	fromAgent: null,
	fromSource: null,
	...over,
});
const server = (
	name: string,
	live: Partial<ToolServerExtras> = {},
	over: Partial<SharedMcpServerView> = {},
) => plain(name, { ...over, live: extras(name, live) });

const CAN: ToolServerCan = {
	addAddress: true,
	addCommand: true,
	enterKey: true,
	signIn: true,
	because: null,
	computer: "studio-pc",
};
const setOf = (
	servers: SharedMcpServerView[],
	over: Partial<SharedSet> = {},
): SharedSet => ({
	decided: "shared",
	instructions: "",
	instructionsFor: [],
	revision: "r1",
	unreadable: false,
	signIn: true,
	can: CAN,
	servers,
	...over,
});

const q = (id: string, from: ParentNode = document) =>
	from.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const must = (id: string, from: ParentNode = document) => {
	const el = q(id, from);
	if (!el) throw new Error(`no ${id}`);
	return el;
};
const row = (name: string) => must(`tool-${name}`);
const buttons = (from: HTMLElement) =>
	[...from.querySelectorAll("button")].map((b) => b.textContent);
const alerts = () =>
	[...document.querySelectorAll("[role=alert]")].map((a) => a.textContent);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 120 && !ready(); i++) await settle();
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
const press = async (el: HTMLElement) => {
	await act(async () => el.click());
	await settle();
};
const type = (id: string, value: string) =>
	act(async () => {
		const el = must(id);
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
const off = (id: string) => (must(id) as HTMLButtonElement).disabled;
const inputType = (id: string) => (must(id) as HTMLInputElement).type;
const held = () => {
	let land: () => void = () => {};
	const promise = new Promise<void>((r) => {
		land = r;
	});
	return { promise, land: () => act(async () => land()) };
};

async function page(
	set: SharedSet | (() => SharedSet),
	{
		api = {} as ApiMap,
		open = undefined as string | undefined,
		signIn = undefined as "done" | "failed" | undefined,
	} = {},
) {
	const app = await renderWithApp(
		<ToolsSettings server={open} signIn={signIn} />,
		{
			api: {
				"operator.whoami": { via: "token", scopes: ["admin:access"] },
				"settings.harnesses.getSettings": { canEditRuntime: true },
				"settings.harnesses.getHarnesses": {
					harnesses: [
						{ id: "claude-code", label: "Claude Code", installed: true },
					],
					instances: [],
					selection: { harness: null },
				},
				"settings.agentSetup.sharedSet": set,
				"settings.agentSetup.sharedSources": [],
				...api,
			},
		},
	);
	await until(() => q(open ? "tool-detail" : "tools-page") !== null);
	await settle();
	return app;
}

/** Answers a call with `server` as changed, and keeps the body it was sent. */
const answers = (sent: unknown[], changed: SharedMcpServerView) => {
	return (req: ApiRequest) => {
		sent.push(req.body);
		return changed;
	};
};

describe("the open Tools page", () => {
	it("reads the shared list again on a live hint for tools, and shows the new state", async () => {
		forgetStreamCursor();
		let state: ToolServerExtras["state"] = "needs-sign-in";
		const app = await page(() => setOf([server("wiki", { state })]));
		const reads = () =>
			app.calls.filter((c) => c === "settings.agentSetup.sharedSet").length;
		expect([reads(), q("tool-live", row("wiki"))?.textContent]).toEqual([
			1,
			"Needs your sign-in",
		]);
		state = "signed-in";
		await act(async () =>
			applyChange(app.queryClient, { cursor: "e.1", topics: ["tools"] }),
		);
		await until(() => reads() === 2);
		await settle();
		expect([reads(), q("tool-live", row("wiki"))?.textContent]).toEqual([
			2,
			"Signed in",
		]);
	});

	it("says it could not read the tools, with Retry that reads again, never an empty list or Add", async () => {
		let failing = true;
		const app = await renderWithApp(<ToolsSettings />, {
			api: {
				"operator.whoami": { via: "token", scopes: ["admin:access"] },
				"settings.harnesses.getSettings": { canEditRuntime: true },
				"settings.harnesses.getHarnesses": {
					harnesses: [],
					instances: [],
					selection: { harness: null },
				},
				"settings.agentSetup.sharedSet": () => {
					if (failing) throw new Error("boom");
					return setOf([server("wiki")]);
				},
				"settings.agentSetup.sharedSources": [],
			},
		});
		await until(
			() =>
				document.body.textContent?.includes("Could not read your tools") ===
				true,
		);
		await settle();
		const retry = [...document.querySelectorAll("button")].find(
			(b) => b.textContent === "Retry",
		);
		expect([
			buttons(document.body),
			q("tools-page"),
			q("tools-none"),
			q("tools-add"),
			document.body.textContent?.includes("Add an MCP server"),
		]).toEqual([["Retry"], null, null, null, false]);
		failing = false;
		await press(retry as HTMLElement);
		await until(() => q("tool-wiki") !== null);
		expect(
			app.calls.filter((c) => c === "settings.agentSetup.sharedSet"),
		).toHaveLength(2);
		expect(document.body.textContent).not.toContain(
			"Could not read your tools",
		);
	});
});

describe("a server's sign-in or key, in the list", () => {
	it("shows each state's words and button, asks more access with moreAccess true, and cancels that server", async () => {
		const sent: [string, unknown][] = [];
		const set = setOf([
			server("wiki", { state: "needs-sign-in" }),
			server("chat", { state: "signing-in" }),
			server("code", { state: "needs-key" }),
			server("fresh", { state: "not-checked" }),
			server("docs", { state: "unreachable", problem: "certificate" }),
			server("issues", {
				state: "signed-in",
				moreAccess: { tools: ["create_issue"], access: ["write"] },
			}),
		]);
		vi.spyOn(window, "open").mockReturnValue(null);
		// The page re-reads the list after a call, so the list changes with it.
		const read = () => set;
		await page(read, {
			api: {
				"settings.toolServers.cancelSignIn": (req: ApiRequest) => {
					sent.push(["cancel", req.body]);
					const after = server("chat", { state: "needs-sign-in" });
					set.servers[1] = after;
					return after;
				},
				"settings.toolServers.startSignIn": (req: ApiRequest) => {
					sent.push(["start", req.body]);
					throw new Error("stop here");
				},
			},
		});
		const shown = (name: string) => [
			q("tool-live", row(name))?.textContent ?? null,
			buttons(row(name)),
		];
		expect(shown("wiki")).toEqual(["Needs your sign-in", ["Sign in"]]);
		expect(shown("chat")).toEqual(["Signing in", ["Cancel"]]);
		expect(shown("code")).toEqual(["Needs a key", ["Enter key"]]);
		expect(shown("fresh")).toEqual([null, []]);
		expect(shown("docs")).toEqual(["Can't be reached", []]);
		expect(row("docs").textContent).toContain(
			"Its certificate couldn't be verified.",
		);
		expect(shown("issues")).toEqual(["Signed in", ["Give access"]]);
		expect(q("tool-needs-access", row("issues"))?.textContent).toBe(
			"Needs more access",
		);
		await press(must("tool-sign-in", row("issues")));
		await press(must("tool-sign-in-cancel", row("chat")));
		expect(sent).toEqual([
			["start", { name: "issues", revision: "rev-issues", moreAccess: true }],
			["cancel", { name: "chat" }],
		]);
		expect(q("tool-live", row("chat"))?.textContent).toBe("Needs your sign-in");
	});

	it.each([
		["false", { signIn: false, can: undefined }],
		["absent", { signIn: undefined, can: undefined }],
	])(
		"shows no state or sign-in button with signIn %s and no live",
		async (_w, over) => {
			const set = setOf([plain("wiki"), plain("code")], over);
			const none = () =>
				[
					"tool-live",
					"tool-needs-access",
					"tool-sign-in",
					"tool-sign-in-cancel",
					"tool-enter-key",
					"tool-sign-out",
					"tool-access",
				].filter((id) => q(id) !== null);
			const app = await page(set);
			expect([q("tool-wiki") !== null, q("tool-code") !== null]).toEqual([
				true,
				true,
			]);
			expect(none()).toEqual([]);
			await app.unmount();
			await page(set, { open: "wiki" });
			expect(q("tool-detail-title")?.textContent).toBe("wiki");
			expect(none()).toEqual([]);
		},
	);
});

describe("Sign in", () => {
	const URL_BACK = "https://auth.example.com/authorize?state=made-up";
	const tab = () => ({
		opener: {} as unknown,
		location: { replace: vi.fn() },
		close: vi.fn(),
	});

	it("opens a tab on the press, sends the name and revision, and sends the tab to the address returned", async () => {
		const opened = tab();
		const open = vi
			.spyOn(window, "open")
			.mockReturnValue(opened as unknown as Window);
		const sent: unknown[] = [];
		const answer = held();
		await page(setOf([server("wiki", { state: "needs-sign-in" })]), {
			api: {
				"settings.toolServers.startSignIn": async (req: ApiRequest) => {
					sent.push(req.body);
					await answer.promise;
					return { url: URL_BACK };
				},
			},
		});
		await press(must("tool-sign-in", row("wiki")));
		expect(open.mock.calls).toEqual([["", "_blank"]]);
		expect(opened.opener).toBeNull();
		expect(opened.location.replace.mock.calls).toEqual([]);
		expect(sent).toEqual([
			{ name: "wiki", revision: "rev-wiki", moreAccess: false },
		]);
		await answer.land();
		await until(() => opened.location.replace.mock.calls.length > 0);
		expect(opened.location.replace.mock.calls).toEqual([[URL_BACK]]);
		expect(opened.close.mock.calls).toEqual([]);
	});

	it("closes the tab and says why in words when the call is refused", async () => {
		const opened = tab();
		vi.spyOn(window, "open").mockReturnValue(opened as unknown as Window);
		await page(setOf([server("wiki", { state: "needs-sign-in" })]));
		const mapped = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = input instanceof Request ? input.url : String(input);
			if (!url.endsWith("/settings/tool-servers/sign-in"))
				return mapped(input, init);
			return new Response(
				JSON.stringify({
					defined: false,
					code: "BAD_REQUEST",
					status: 400,
					message: "refused",
					data: { reason: "not-https" },
				}),
				{ status: 400, headers: { "Content-Type": "application/json" } },
			);
		}) as typeof fetch;
		await press(must("tool-sign-in", row("wiki")));
		await until(() => alerts().length > 0);
		expect(alerts()).toEqual([
			"This works only over HTTPS or on the computer running PrismaLens.",
		]);
		expect(opened.close.mock.calls).toEqual([[]]);
		expect(opened.location.replace.mock.calls).toEqual([]);
	});
});

describe("the key form", () => {
	const SAVE = "settings.toolServers.saveKey";
	const openForm = async (
		asked: SharedMcpServerView,
		api: ApiMap,
	): Promise<void> => {
		await page(setOf([asked]), { api });
		await press(must("tool-enter-key", row(asked.name)));
	};

	it("keeps Save off until filled, sends a plain key as bearer from a password field, and closes", async () => {
		const sent: unknown[] = [];
		await openForm(server("code", { state: "needs-key" }), {
			[SAVE]: answers(sent, server("code", { state: "key-saved" })),
		});
		expect([inputType("tool-key"), off("tool-key-save")]).toEqual([
			"password",
			true,
		]);
		await type("tool-key", "made-up-key");
		expect(off("tool-key-save")).toBe(false);
		await press(must("tool-key-save"));
		expect(sent).toEqual([
			{
				name: "code",
				revision: "rev-code",
				key: { as: "bearer", value: "made-up-key" },
			},
		]);
		expect(q("tool-key-form")).toBeNull();
	});

	it("sends a header's name and value after Use another header", async () => {
		const sent: unknown[] = [];
		await openForm(server("code", { state: "needs-key" }), {
			[SAVE]: answers(sent, server("code", { state: "key-saved" })),
		});
		await press(must("tool-key-header-toggle"));
		await type("tool-key", "made-up-key");
		await type("tool-key-header", "");
		expect(off("tool-key-save")).toBe(true);
		await type("tool-key-header", "X-Made-Up");
		expect(off("tool-key-save")).toBe(false);
		await press(must("tool-key-save"));
		expect(sent).toEqual([
			{
				name: "code",
				revision: "rev-code",
				key: { as: "header", name: "X-Made-Up", value: "made-up-key" },
			},
		]);
		expect(q("tool-key-form")).toBeNull();
	});

	it("sends the named values of a copied server, from password fields, once all are filled", async () => {
		const sent: unknown[] = [];
		const names = {
			fromAgent: "codex",
			valueNames: ["DOCS_TOKEN", "DOCS_ORG"],
			missingValues: ["DOCS_TOKEN", "DOCS_ORG"],
		};
		await openForm(server("docs", { state: "needs-key" }, names), {
			[SAVE]: answers(sent, server("docs", { state: "key-saved" })),
		});
		expect([
			q("tool-key"),
			inputType("tool-value-DOCS_TOKEN"),
			inputType("tool-value-DOCS_ORG"),
			off("tool-key-save"),
		]).toEqual([null, "password", "password", true]);
		await type("tool-value-DOCS_TOKEN", "made-up-token");
		expect(off("tool-key-save")).toBe(true);
		await type("tool-value-DOCS_ORG", "made-up-org");
		expect(off("tool-key-save")).toBe(false);
		await press(must("tool-key-save"));
		expect(sent).toEqual([
			{
				name: "docs",
				revision: "rev-docs",
				key: {
					as: "values",
					values: {
						DOCS_TOKEN: "made-up-token",
						DOCS_ORG: "made-up-org",
					},
				},
			},
		]);
		expect(q("tool-key-form")).toBeNull();
	});

	it("stays open with the reason after a refusal", async () => {
		await openForm(server("code", { state: "needs-key" }), {
			[SAVE]: () => {
				throw new Error("The host refused this key");
			},
		});
		await type("tool-key", "made-up-key");
		await press(must("tool-key-save"));
		await until(() => alerts().length > 0);
		expect(alerts()).toEqual(["The host refused this key"]);
		expect((q("tool-key") as HTMLInputElement | null)?.value).toBe(
			"made-up-key",
		);
	});
});

describe("the person's own client", () => {
	const openKey = async (ways: ToolServerExtras["ways"], api: ApiMap = {}) => {
		await page(setOf([server("code", { state: "needs-key", ways })]), { api });
		await press(must("tool-enter-key", row("code")));
	};

	it("is offered as Use a client ID only when ways has client-id", async () => {
		await openKey(["key"]);
		expect([q("tool-key-form") !== null, q("tool-use-client")]).toEqual([
			true,
			null,
		]);
		expect(q("tool-client-form")).toBeNull();
	});

	it("shows and copies the return address, and sends the id, with no secret when none is typed", async () => {
		const copy = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: copy },
		});
		const sent: unknown[] = [];
		await openKey(["key", "client-id"], {
			"settings.toolServers.saveClient": answers(sent, server("code")),
		});
		expect(q("tool-client-form")).toBeNull();
		await press(must("tool-use-client"));
		const address = "https://pl.example.com/api/mcp/sign-in/code/return";
		const block = must("tool-return-address");
		expect(block.textContent).toContain(address);
		const button = must("block-copy", block);
		expect(button.getAttribute("aria-label")).toBe("Copy address");
		await press(button);
		expect(copy.mock.calls).toEqual([[address]]);
		expect(off("tool-client-save")).toBe(true);
		await type("tool-client-id", "made-up-id");
		await press(must("tool-client-save"));
		expect(sent).toEqual([
			{ name: "code", revision: "rev-code", client: { id: "made-up-id" } },
		]);
		expect(q("tool-client-form")).toBeNull();
	});

	it("sends the secret, from a password field, when one is typed", async () => {
		const sent: unknown[] = [];
		await openKey(["client-id", "key"], {
			"settings.toolServers.saveClient": answers(sent, server("code")),
		});
		await press(must("tool-use-client"));
		expect(inputType("tool-client-secret")).toBe("password");
		await type("tool-client-id", "made-up-id");
		await type("tool-client-secret", "made-up-secret");
		await press(must("tool-client-save"));
		expect(sent).toEqual([
			{
				name: "code",
				revision: "rev-code",
				client: { id: "made-up-id", secret: "made-up-secret" },
			},
		]);
	});

	it("goes back with Use a key when ways has key", async () => {
		await openKey(["client-id", "key"]);
		await press(must("tool-use-client"));
		await press(must("tool-use-key"));
		expect([q("tool-key-form") !== null, q("tool-client-form")]).toEqual([
			true,
			null,
		]);
	});

	it("has no Use a key when ways has no key", async () => {
		await openKey(["client-id"]);
		await press(must("tool-use-client"));
		expect([q("tool-client-form") !== null, q("tool-use-key")]).toEqual([
			true,
			null,
		]);
	});
});

describe("the network question", () => {
	const ASK: ToolServerExtras["network"] = [
		{
			id: "question-7",
			host: "auth.example.com",
			port: 8443,
			address: "192.168.1.20",
			what: "sign-in",
		},
	];
	const SAYS =
		"intranet wants to reach auth.example.com:8443 (192.168.1.20), inside your network.";

	it.each([
		["Allow", "tool-network-allow", true],
		["Don't allow", "tool-network-refuse", false],
	])(
		"names the server, host, port and address; %s sends the question's id",
		async (label, id, allow) => {
			const sent: unknown[] = [];
			await page(setOf([server("intranet", { network: ASK })]), {
				api: {
					"settings.toolServers.answerNetwork": answers(
						sent,
						server("intranet"),
					),
				},
			});
			expect(must("tool-network").querySelector("p")?.textContent).toBe(SAYS);
			expect(must(id).textContent).toBe(label);
			await press(must(id));
			expect(sent).toEqual([
				{ name: "intranet", revision: "rev-intranet", id: "question-7", allow },
			]);
		},
	);

	it("is shown to a non-owner without buttons", async () => {
		await page(
			setOf([server("intranet", { network: ASK })], {
				can: {
					...CAN,
					signIn: false,
					enterKey: false,
					because: "not-owner",
				},
			}),
		);
		expect(must("tool-network").textContent).toBe(SAYS);
		expect(buttons(must("tool-network"))).toEqual([]);
	});
});

describe("Sign out", () => {
	it("says the service didn't confirm it, by the server's name", async () => {
		const sent: unknown[] = [];
		await page(setOf([server("tickets", { state: "signed-in" })]), {
			open: "tickets",
			api: {
				"settings.toolServers.signOut": (req: ApiRequest) => {
					sent.push(req.body);
					return {
						server: server("tickets", { state: "needs-sign-in" }),
						confirmed: false,
					};
				},
			},
		});
		expect(q("tool-unconfirmed")).toBeNull();
		await press(must("tool-sign-out"));
		expect(sent).toEqual([{ name: "tickets" }]);
		expect(must("tool-unconfirmed").textContent).toBe(
			"Signed out here. tickets didn't confirm it.",
		);
	});
});

describe("a person who can't sign in or enter a key", () => {
	it.each([
		[
			"isn't the owner",
			"not-owner",
			"Only the owner of this PrismaLens can do this.",
		],
		["isn't on HTTPS", "not-https", "Sign in on studio-pc."],
	] as const)(
		"gets no sign-in or key button and reads why when the person %s",
		async (_w, because, why) => {
			const set = setOf(
				[
					server("wiki", { state: "needs-sign-in" }),
					server("code", { state: "needs-key" }),
				],
				{ can: { ...CAN, signIn: false, enterKey: false, because } },
			);
			const pressable = () =>
				["tool-sign-in", "tool-enter-key"].filter((id) => q(id) !== null);
			const app = await page(set);
			expect(pressable()).toEqual([]);
			await app.unmount();
			for (const name of ["wiki", "code"]) {
				const open = await page(set, { open: name });
				expect(pressable()).toEqual([]);
				expect(must("tool-access-main").textContent).toContain(why);
				await open.unmount();
			}
		},
	);
});

describe("a sign-in that came back failed", () => {
	const LOST = "That sign-in link no longer works. Start again here.";
	const at = (search: Record<string, string>) => {
		const { server: open, signIn } = validateSettingsSearch(search);
		return { open, signIn };
	};

	it("says the link no longer works when it names no server", async () => {
		await page(setOf([server("wiki")]), {
			...at({ tab: "tools", signIn: "failed" }),
		});
		expect(q("tools-sign-in-lost")?.textContent).toBe(LOST);
	});

	it("opens the named server's page without that line", async () => {
		await page(setOf([server("wiki")]), {
			...at({ tab: "tools", server: "wiki", signIn: "failed" }),
		});
		expect(q("tool-detail-title")?.textContent).toBe("wiki");
		expect(q("tools-sign-in-lost")).toBeNull();
		expect(document.body.textContent).not.toContain(LOST);
	});
});

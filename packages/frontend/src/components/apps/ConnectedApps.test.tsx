// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import {
	ALPHA,
	all,
	api,
	appList,
	button,
	buttons,
	choose,
	click,
	client,
	find,
	get,
	limits,
	mount,
	owner,
	record,
	refuseAllow,
	request,
	text,
	type,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ConnectedApps } from "./ConnectedApps";
import { SignInPage } from "./SignInPage";

afterEach(() => {
	vi.useRealTimers();
});

const shows = (testId: string) => waitForUi(() => void get(testId));

/** The list as a server holds it: a later read sees what a test changed. */
function served(initial = appList()) {
	const state = { list: initial };
	return { state, route: () => state.list };
}

it("tells someone who is not the owner so, and never asks for the list", async () => {
	const app = await mount(
		<ConnectedApps />,
		api({ "operator.whoami": owner(false) }),
	);
	await shows("apps-owner-only");
	expect(text("apps-owner-only")).toBe(
		"Only the owner manages connected apps.",
	);
	expect(app.calls).not.toContain("toolClients.manage.list");
});

it("says Connected apps are off, with no Connect button, while not enabled", async () => {
	await mount(
		<ConnectedApps />,
		api({ "toolClients.manage.list": appList({ enabled: false }) }),
	);
	await shows("apps-disabled");
	expect(text("apps-disabled")).toBe("Connected apps are off");
	expect(buttons()).toEqual([]);
});

it("offers one Connect an app button when nothing is connected", async () => {
	await mount(<ConnectedApps />, api());
	await shows("apps-none");
	expect(text("apps-none")).toBe("No apps connected yetConnect an app");
	expect(buttons()).toEqual(["Connect an app"]);
});

describe("a request", () => {
	const one = (over = {}) => appList({ requests: [request(over)] });

	it("is listed under Wants to connect with its name, address, Refuse and Allow", async () => {
		await mount(<ConnectedApps />, api({ "toolClients.manage.list": one() }));
		await shows("app-request-req-1");
		const row = get("app-request-req-1");
		expect(get("apps-requests").querySelector("h2, h3")?.textContent).toContain(
			"Wants to connect",
		);
		expect(row.textContent).toContain("Field Kit");
		expect(row.textContent).toContain("Through localhost:6474");
		expect(get("app-refuse").textContent).toBe("Refuse");
		expect(get("app-allow").textContent).toBe("Allow");
		expect(find("app-name-in-use")).toBeNull();
	});

	it("says when an app of that name is connected already", async () => {
		await mount(
			<ConnectedApps />,
			api({ "toolClients.manage.list": one({ nameInUse: true }) }),
		);
		await shows("app-name-in-use");
		expect(text("app-name-in-use")).toBe(
			"You already have a Field Kit connected.",
		);
	});

	it("takes no Allow or Refuse for 500 ms, then posts the shown limits", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		const shown = limits({ level: "supervised", projects: [] });
		const allow = record(request({ state: "allowed" }));
		const refuse = record({ refused: true });
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": one({ limits: shown }),
				"toolClients.manage.allow": allow.route,
				"toolClients.manage.refuse": refuse.route,
			}),
		);
		await shows("app-allow");
		vi.advanceTimersByTime(500);
		await click(get("app-allow"));
		await click(get("app-refuse"));
		expect([allow.seen, refuse.seen]).toEqual([[], []]);
		vi.advanceTimersByTime(1);
		await click(get("app-allow"));
		await waitForUi(() => expect(allow.seen).toHaveLength(1));
		expect(allow.seen[0]?.params).toEqual({ id: "req-1" });
		expect(allow.seen[0]?.body).toStrictEqual({ limits: shown });
	});

	it.each([
		["every project", null, "All projects"],
		["no project", [], "No projects"],
	])("shows %s as itself", async (_, projects, line) => {
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": one({ limits: limits({ projects }) }),
			}),
		);
		await shows("app-projects");
		expect(text("app-projects")).toBe(line);
	});

	it("disables the permission level while read only", async () => {
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": one({ limits: limits({ scope: "view" }) }),
			}),
		);
		await shows("app-level");
		expect((get("app-level") as HTMLButtonElement).disabled).toBe(true);
	});

	it("asks before Full access, which Allow sends only once it is confirmed", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		const allow = record(request({ state: "allowed" }));
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": one(),
				"toolClients.manage.allow": allow.route,
			}),
		);
		await shows("app-level");
		await choose("app-level", "Full access");
		await shows("app-full-access");
		expect(text("app-level")).toBe("Auto-accept edits");
		await click(get("app-full-access-ok"));
		await waitForUi(() => expect(find("app-full-access")).toBeNull());
		expect(text("app-level")).toBe("Full access");
		expect(allow.seen).toEqual([]);
		vi.advanceTimersByTime(501);
		await click(get("app-allow"));
		await waitForUi(() => expect(allow.seen).toHaveLength(1));
		expect(allow.seen[0]?.body).toStrictEqual({
			limits: limits({ level: "full-access" }),
		});
	});

	it("posts Refuse to the refuse route and leaves the list", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		const server = served(one());
		const refuse = record({ refused: true });
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": server.route,
				"toolClients.manage.refuse": (req) => {
					server.state.list = appList();
					return refuse.route(req);
				},
			}),
		);
		await shows("app-refuse");
		vi.advanceTimersByTime(501);
		await click(get("app-refuse"));
		await shows("apps-none");
		expect(refuse.seen.map((r) => r.params)).toEqual([{ id: "req-1" }]);
		expect(find("app-request-req-1")).toBeNull();
	});

	it("that is allowed waits for the app, with no buttons", async () => {
		await mount(
			<ConnectedApps />,
			api({ "toolClients.manage.list": one({ state: "allowed" }) }),
		);
		await shows("app-allowed");
		expect(text("app-allowed")).toBe("Allowed. Waiting for the app to finish.");
		expect(buttons(get("app-request-req-1"))).toEqual([]);
	});
});

describe("a request that needs the other browser's code", () => {
	const open = async (over = {}) => {
		vi.useFakeTimers({ toFake: ["performance"] });
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": appList({
					requests: [request({ needsCode: true })],
				}),
				...over,
			}),
		);
		await shows("app-code");
		vi.advanceTimersByTime(501);
	};
	const code = () => get("app-code") as HTMLInputElement;
	const allowButton = () => get("app-allow") as HTMLButtonElement;

	it("keeps digits only, 6 at most, and holds Allow until there are 6", async () => {
		const allow = record(request({ state: "allowed" }));
		await open({ "toolClients.manage.allow": allow.route });
		expect(
			document.body.querySelector(`label[for="${code().id}"]`)?.textContent,
		).toBe("Code on the sign-in page");
		await type(code(), "a1 2-345");
		expect(code().value).toBe("12345");
		expect(allowButton().disabled).toBe(true);
		await type(code(), "0123456789");
		expect(code().value).toBe("012345");
		expect(allowButton().disabled).toBe(false);
		await click(allowButton());
		await waitForUi(() => expect(allow.seen).toHaveLength(1));
		expect(allow.seen[0]?.body).toStrictEqual({
			limits: limits(),
			code: "012345",
		});
	});

	it("asks for the code on the sign-in page when the server needs one", async () => {
		await open();
		refuseAllow({ reason: "code_needed", triesLeft: 5 });
		await type(code(), "111111");
		await click(allowButton());
		await waitForUi(() =>
			expect(
				get("app-answer").querySelector('[role="alert"]')?.textContent,
			).toBe("Enter the code shown on the sign-in page."),
		);
	});

	it.each([
		[4, "Wrong code. 4 tries left."],
		[1, "Wrong code. 1 try left."],
	])(
		"says how many tries are left after a wrong code: %i",
		async (left, line) => {
			await open();
			refuseAllow({ reason: "code_wrong", triesLeft: left });
			await type(code(), "111111");
			await click(allowButton());
			await waitForUi(() =>
				expect(
					get("app-answer").querySelector('[role="alert"]')?.textContent,
				).toBe(line),
			);
		},
	);
});

it.each([
	["in the list", <ConnectedApps key="list" />],
	["on the sign-in page", <SignInPage key="page" address="local" id="req-1" />],
])(
	"keeps Refuse and Allow together in a group of their own %s",
	async (_, ui) => {
		const asked = request({ needsCode: true });
		await mount(
			ui,
			api({
				"toolClients.manage.list": appList({ requests: [asked] }),
				"toolClients.signIn": { view: "answer", request: asked },
			}),
		);
		await shows("app-allow");
		const group = get("app-allow").parentElement;
		expect([...(group?.children ?? [])]).toEqual([
			get("app-refuse"),
			get("app-allow"),
		]);
	},
);

it("shows each connected app's limits, and the ones that are off under Disconnected with why", async () => {
	await mount(
		<ConnectedApps />,
		api({
			"toolClients.manage.list": appList({
				clients: [
					client({ limits: limits({ projects: [ALPHA] }) }),
					client({
						id: "app-2",
						name: "Old Tool",
						limits: limits({ scope: "view", projects: [] }),
					}),
					client({
						id: "app-3",
						name: "Gone Tool",
						state: "off",
						offReason: "unused",
						offAt: "2026-10-12T10:00:00Z",
					}),
				],
			}),
		}),
	);
	await waitForUi(() =>
		expect(text("app-app-1")).toContain("Up to Auto-accept edits · demo/alpha"),
	);
	expect(text("app-app-2")).toContain("Read only · No projects");
	const off = get("apps-off");
	expect(off.textContent).toContain("Disconnected");
	expect(off.textContent).toContain("Gone Tool");
	expect(off.textContent).toContain("Not used for 30 days");
	expect(off.textContent).not.toContain("Lab Notebook");
	expect(off.textContent).not.toContain("Old Tool");
});

it("closes the setup text when a new request comes in", async () => {
	const server = served();
	const app = await mount(
		<ConnectedApps />,
		api({
			"toolClients.manage.list": server.route,
			"toolClients.manage.setup": {
				url: "http://localhost:6474/mcp",
				add: "tool add prismalens",
				signIn: "tool sign-in prismalens",
			},
		}),
	);
	await shows("app-connect-open");
	await click(get("app-connect-open"));
	await shows("app-setup");
	expect(text("app-setup")).toContain("tool add prismalens");
	expect(text("app-setup")).not.toContain("tool sign-in prismalens");
	server.state.list = appList({ requests: [request()] });
	await act(async () => {
		await app.queryClient.invalidateQueries({
			queryKey: orpc.toolClients.key(),
		});
	});
	await shows("app-request-req-1");
	expect(all("app-setup")).toEqual([]);
	expect(find("apps-connecting")).toBeNull();
	expect(() => button("Cancel")).toThrow('no button "Cancel"');
});

const copied = () =>
	[...get("app-setup").querySelectorAll("span.font-mono")].map(
		(s) => s.textContent,
	);

it.each([
	[
		"an add command of two lines",
		"tool mcp add prismalens\ntool mcp login prismalens",
		null,
	],
	[
		"an add command that signs in itself, without the sign-in command again",
		"tool add prismalens",
		"tool sign-in prismalens",
	],
	["the address when the server has neither command", null, null],
])("Connect an app shows %s", async (_, add, signIn) => {
	const url = "http://localhost:6474/mcp";
	await mount(
		<ConnectedApps />,
		api({ "toolClients.manage.setup": { url, add, signIn } }),
	);
	await shows("app-connect-open");
	await click(get("app-connect-open"));
	await shows("app-setup");
	expect(copied()).toEqual([add ?? url]);
});

it.each([
	[
		"the sign-in command alone",
		"tool add prismalens",
		"tool sign-in prismalens",
		"tool sign-in prismalens",
	],
	[
		"the address when the server has neither command",
		null,
		null,
		"http://localhost:6474/mcp",
	],
])("Connect again shows %s", async (_, add, signIn, shown) => {
	await mount(
		<ConnectedApps />,
		api({
			"toolClients.manage.list": appList({
				clients: [client({ state: "off", offReason: "disconnected" })],
			}),
			"toolClients.manage.setup": {
				url: "http://localhost:6474/mcp",
				add,
				signIn,
			},
		}),
	);
	await shows("app-connect-again");
	await click(get("app-connect-again"));
	await shows("app-setup");
	expect(copied()).toEqual([shown]);
});

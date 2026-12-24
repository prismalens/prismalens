// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClient, ToolClientList } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	api,
	appList,
	button,
	click,
	client,
	get,
	mount,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ConnectedApps } from "./ConnectedApps";

type Door = ToolClientList["addresses"]["local"];
const open: Door = { state: "open", url: "http://localhost:6474/mcp" };
const taken: Door = { state: "port_taken", url: null };
const none: Door = { state: "none", url: null };

const HELD =
	"Another program is using the address apps connect to. Close it, then restart PrismaLens.";

const said = () => (document.body.textContent ?? "").split(HELD).length - 1;

const connected = client();
const off = client({ state: "off", offReason: "disconnected" });
const offHttps = client({
	state: "off",
	offReason: "disconnected",
	address: "https",
});

async function show(
	clients: ToolClient[],
	local: Door,
	page?: ToolClient,
	https: Door = open,
) {
	await mount(
		<ConnectedApps app={page?.id} />,
		api({
			"toolClients.manage.list": appList({
				clients,
				addresses: { local, https },
			}),
			"toolClients.manage.setup": {
				url: "http://localhost:6474/mcp",
				add: null,
				signIn: "tool sign-in prismalens",
			},
		}),
	);
	const drawn = page
		? "app-detail-limits"
		: clients.length
			? `app-${clients[0]?.id}`
			: "apps-none";
	await waitForUi(() => void get(drawn));
}

async function press(testId: string) {
	await click(get(testId));
}

describe("a held port on the list", () => {
	it.each([
		["a connected app", [connected]],
		["no app", []],
	])("is said once, with nothing pressed, with %s", async (_, clients) => {
		await show(clients, taken);
		expect(said()).toBe(1);
	});

	it.each([
		["a connected app", [connected]],
		["no app", []],
	])("is said once with Connect an app open, with %s", async (_, clients) => {
		await show(clients, taken);
		await press("app-connect-open");
		await waitForUi(() => void get("apps-connecting"));
		expect(said()).toBe(1);
	});

	it.each([
		["this computer", off],
		["HTTPS", offHttps],
	])("is said once with Connect again open on an app of %s", async (_, app) => {
		await show([app], taken);
		await press("app-connect-again");
		await waitForUi(() => void get("app-again"));
		expect(said()).toBe(1);
	});

	it("is said once with Connect an app set to another computer", async () => {
		await show([connected], taken);
		await press("app-connect-open");
		await waitForUi(() => void button("Another"));
		await click(button("Another"));
		await waitForUi(() => void get("app-setup"));
		expect(said()).toBe(1);
	});
});

describe("a held port on one app's page", () => {
	it.each([
		["connected", connected],
		["off", off],
	])("is said once for an app of this computer that is %s", async (_, app) => {
		await show([app], taken, app);
		expect(said()).toBe(1);
	});

	it("is said once with Connect again open", async () => {
		await show([off], taken, off);
		await press("app-connect-again");
		await waitForUi(() => void get("app-again"));
		expect(said()).toBe(1);
	});

	it("is not said for an app that connects over HTTPS", async () => {
		await show([offHttps], taken, offHttps);
		expect(said()).toBe(0);
	});
});

describe.each([
	["open", open],
	["none", none],
])("with the local address %s and no form open", (_, local) => {
	it.each([
		["the list", undefined],
		["an app's page", off],
	])("%s does not say the port is held", async (_, page) => {
		await show([off], local, page);
		expect(said()).toBe(0);
	});
});

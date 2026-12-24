// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClient, ToolClientList } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	api,
	appList,
	click,
	client,
	get,
	mount,
	record,
	text,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ConnectedApps } from "./ConnectedApps";

type Door = ToolClientList["addresses"]["local"];
const open: Door = { state: "open", url: "http://localhost:6474/mcp" };
const taken: Door = { state: "port_taken", url: null };
const none: Door = { state: "none", url: null };

const TAKEN =
	"Another program is using the address apps connect to. Close it, then restart PrismaLens.";
const NONE = "Apps can't connect to this PrismaLens at this address.";

const off = (address: "local" | "https") =>
	client({ state: "off", offReason: "disconnected", address });

async function connectAgain(
	app: ToolClient,
	addresses: ToolClientList["addresses"],
	from: "list" | "page",
) {
	const setup = record({
		url: "http://localhost:6474/mcp",
		add: null,
		signIn: "tool sign-in prismalens",
	});
	await mount(
		<ConnectedApps app={from === "page" ? app.id : undefined} />,
		api({
			"toolClients.manage.list": appList({ clients: [app], addresses }),
			"toolClients.manage.setup": setup.route,
		}),
	);
	await waitForUi(() => void get("app-connect-again"));
	await click(get("app-connect-again"));
	return setup;
}

describe.each(["list", "page"] as const)("Connect again on the %s", (from) => {
	it.each(["local", "https"] as const)(
		"asks the setup route for the app's own address: %s",
		async (address) => {
			const setup = await connectAgain(
				off(address),
				{ local: open, https: open },
				from,
			);
			await waitForUi(() =>
				expect(text("app-setup")).toContain("tool sign-in prismalens"),
			);
			expect(setup.seen.map((r) => r.query)).toEqual([
				{ kind: "other", address },
			]);
		},
	);

	it.each([
		["local", "port_taken", { local: taken, https: open }, TAKEN],
		["local", "none", { local: none, https: open }, NONE],
		["https", "port_taken", { local: open, https: taken }, TAKEN],
		["https", "none", { local: open, https: none }, NONE],
	] as const)(
		"says why, asking no setup, when the app's %s address is %s",
		async (address, _, addresses, sentence) => {
			const setup = await connectAgain(off(address), addresses, from);
			await waitForUi(() => expect(text("state-problem")).toBe(sentence));
			expect(setup.seen).toEqual([]);
		},
	);
});

it.each([
	["port_taken", taken, TAKEN],
	["none", none, NONE],
])(
	"Connect an app says why when the address is %s",
	async (_, local, sentence) => {
		await mount(
			<ConnectedApps />,
			api({
				"toolClients.manage.list": appList({
					addresses: { local, https: none },
				}),
			}),
		);
		await waitForUi(() => void get("app-connect-open"));
		await click(get("app-connect-open"));
		await waitForUi(() => expect(text("state-problem")).toBe(sentence));
	},
);

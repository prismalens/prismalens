// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClient } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import type { ApiMap } from "@/test/render";
import {
	api,
	appList,
	click,
	client,
	find,
	get,
	mount,
	record,
	text,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ConnectedApps } from "./ConnectedApps";

const off = (running: number) =>
	client({ state: "off", offReason: "disconnected", running });

async function open(app: ToolClient, routes: ApiMap = {}) {
	await mount(
		<ConnectedApps app={app.id} />,
		api({
			"toolClients.manage.list": appList({ clients: [app] }),
			...routes,
		}),
	);
	await waitForUi(() => void get("app-detail-limits"));
}

describe("an app that is off with threads still running", () => {
	it.each([
		[2, "2 threads are still running", "Stop them"],
		[1, "1 thread is still running", "Stop it"],
	])("says so and stops them on a press: %i", async (running, line, label) => {
		const disconnect = record({ client: off(0), threads: [] });
		await open(off(running), {
			"toolClients.manage.disconnect": disconnect.route,
		});
		expect(text("app-running-after")).toBe(`${line}${label}`);
		expect(text("app-stop-running")).toBe(label);
		await click(get("app-stop-running"));
		await waitForUi(() => expect(disconnect.seen).toHaveLength(1));
		expect(disconnect.seen[0]?.params).toEqual({ id: "app-1" });
		expect(disconnect.seen[0]?.body).toStrictEqual({ stopRunning: true });
	});

	it.each([
		["that is off with none running", off(0)],
		["that is connected", client({ running: 2 })],
	])("is not said of an app %s", async (_, app) => {
		await open(app);
		expect(find("app-running-after")).toBeNull();
		expect(find("app-stop-running")).toBeNull();
	});

	it.each([
		[
			"a timer or a pull request can start again",
			"stopped",
			["timer", "pull_request"],
			"Stopped, but a timer or a pull request it watches can start it again",
		],
		["could not be stopped", "not_stopped", [], "Could not be stopped"],
	])("after a stop, says a thread %s", async (_, result, wakes, line) => {
		const disconnect = record({
			client: off(0),
			threads: [
				{ thread: { id: "t1", title: "Tidy the changelog" }, result, wakes },
			],
		});
		await open(off(1), {
			"toolClients.manage.disconnect": disconnect.route,
		});
		await click(get("app-stop-running"));
		await waitForUi(() => void get("app-still-running"));
		expect(text("app-still-running")).toBe(`Tidy the changelog${line}`);
	});
});

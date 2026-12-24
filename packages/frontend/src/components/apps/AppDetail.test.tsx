// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClient, ToolClientEvent } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { TOAST_SLOT_ID, Toaster } from "@/components/ui/toaster";
import type { ApiMap } from "@/test/render";
import {
	ALPHA,
	all,
	api,
	appList,
	button,
	choose,
	click,
	client,
	find,
	get,
	limits,
	mount,
	record,
	text,
	type,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { ConnectedApps } from "./ConnectedApps";

const shows = (testId: string) => waitForUi(() => void get(testId));

async function open(app: ToolClient, routes: ApiMap = {}) {
	const mounted = await mount(
		<>
			<ConnectedApps app={app.id} />
			<Toaster />
		</>,
		api({
			"toolClients.manage.list": appList({ clients: [app] }),
			...routes,
		}),
	);
	await shows("app-detail-limits");
	return mounted;
}

const projectsButton = () => get("app-projects") as HTMLButtonElement;
const box = (label: string) => {
	const found = [...get("app-projects-list").querySelectorAll("label")].find(
		(l) => l.textContent === label,
	);
	const checkbox = found?.querySelector<HTMLElement>('[role="checkbox"]');
	if (!checkbox) throw new Error(`no checkbox "${label}"`);
	return checkbox;
};

describe("an app's limits", () => {
	it.each([
		["every project", null, "All projects", "true"],
		["no project", [], "No projects", "false"],
	])("show %s as itself", async (_, projects, line, checked) => {
		await open(client({ limits: limits({ projects }) }));
		await waitForUi(() => expect(projectsButton().textContent).toBe(line));
		await click(projectsButton());
		expect(box("All projects").getAttribute("aria-checked")).toBe(checked);
		expect(box("demo/alpha").getAttribute("aria-checked")).toBe("false");
	});

	it.each([
		["every project is unticked: none", null, "All projects", []],
		["All projects is ticked: all", [], "All projects", null],
		["the last project is unticked: none", [ALPHA], "demo/alpha", []],
		["a project is ticked: that one", [], "demo/alpha", [ALPHA]],
	])("send what was chosen when %s", async (_, from, label, sent) => {
		const update = record(client());
		await open(client({ limits: limits({ projects: from }) }), {
			"toolClients.manage.update": update.route,
		});
		await click(projectsButton());
		await waitForUi(() => void box(label));
		await click(box(label));
		await waitForUi(() => expect(update.seen).toHaveLength(1));
		expect(update.seen[0]?.body).toStrictEqual({
			limits: limits({ projects: sent }),
		});
	});

	it("disable the permission level while read only", async () => {
		await open(client({ limits: limits({ scope: "view" }) }));
		expect((get("app-level") as HTMLButtonElement).disabled).toBe(true);
		expect((get("app-scope") as HTMLButtonElement).disabled).toBe(false);
	});

	it("send only limits, at once, for another level", async () => {
		const update = record(client());
		await open(client(), { "toolClients.manage.update": update.route });
		expect((get("app-level") as HTMLButtonElement).disabled).toBe(false);
		await choose("app-level", "Ask always");
		await waitForUi(() => expect(update.seen).toHaveLength(1));
		expect(update.seen[0]?.params).toEqual({ id: "app-1" });
		expect(update.seen[0]?.body).toStrictEqual({
			limits: limits({ level: "supervised" }),
		});
	});

	it("ask before Full access, and send nothing until it is confirmed", async () => {
		const update = record(client());
		await open(client(), { "toolClients.manage.update": update.route });
		await choose("app-level", "Full access");
		await shows("app-full-access");
		expect(get("app-full-access").textContent).toContain(
			"Give Lab Notebook full access?",
		);
		expect(update.seen).toEqual([]);
		await click(get("app-full-access-ok"));
		await waitForUi(() => expect(update.seen).toHaveLength(1));
		expect(update.seen[0]?.body).toStrictEqual({
			limits: limits({ level: "full-access" }),
		});
	});

	it("send nothing when Full access is cancelled", async () => {
		const update = record(client());
		await open(client(), { "toolClients.manage.update": update.route });
		await choose("app-level", "Full access");
		await shows("app-full-access");
		await click(get("app-full-access-cancel"));
		await waitForUi(() => expect(find("app-full-access")).toBeNull());
		expect(update.seen).toEqual([]);
	});
});

it("renames with only the name in the change", async () => {
	const update = record(client({ name: "Bench Log" }));
	await open(client(), { "toolClients.manage.update": update.route });
	const name = get("app-name");
	await act(async () => name.focus());
	await type(name, "Bench Log");
	await act(async () => name.blur());
	await waitForUi(() => expect(update.seen).toHaveLength(1));
	expect(update.seen[0]?.params).toEqual({ id: "app-1" });
	expect(update.seen[0]?.body).toStrictEqual({ name: "Bench Log" });
});

describe("Disconnect", () => {
	const answer = (threads: unknown[] = []) =>
		record({
			client: client({ state: "off", offReason: "disconnected" }),
			threads,
		});

	it("acts at once, asking nothing, with nothing running", async () => {
		const disconnect = answer();
		const app = await open(client(), {
			"toolClients.manage.disconnect": disconnect.route,
		});
		await click(get("app-disconnect"));
		await waitForUi(() => {
			expect(disconnect.seen).toHaveLength(1);
			expect(app.queryClient.isMutating()).toBe(0);
		});
		expect(disconnect.seen.map((r) => r.body)).toStrictEqual([
			{ stopRunning: false },
		]);
		expect(find("app-disconnect-confirm")).toBeNull();
	});

	it.each([
		["leaves them running", false],
		["stops them too", true],
	])("asks first, then %s as chosen", async (_, stop) => {
		const disconnect = answer();
		await open(client({ running: 2 }), {
			"toolClients.manage.disconnect": disconnect.route,
		});
		await click(get("app-disconnect"));
		await shows("app-disconnect-confirm");
		expect(disconnect.seen).toEqual([]);
		if (stop) await click(get("app-stop-too"));
		await click(get("app-disconnect-confirm-ok"));
		await waitForUi(() => expect(disconnect.seen).toHaveLength(1));
		expect(disconnect.seen[0]?.body).toStrictEqual({ stopRunning: stop });
	});

	it("shows a thread it could not stop", async () => {
		const disconnect = answer([
			{
				thread: { id: "t1", title: "Tidy the changelog" },
				result: "not_stopped",
				wakes: [],
			},
			{
				thread: { id: "t2", title: "Rename a helper" },
				result: "stopped",
				wakes: [],
			},
		]);
		await open(client({ running: 2 }), {
			"toolClients.manage.disconnect": disconnect.route,
		});
		await click(get("app-disconnect"));
		await shows("app-disconnect-confirm");
		await click(get("app-stop-too"));
		await click(get("app-disconnect-confirm-ok"));
		await shows("app-still-running");
		expect(text("app-still-running")).toBe(
			"Tidy the changelogCould not be stopped",
		);
	});
});

it("lists activity in the server's order, pages with the cursor, and takes a row with no thread", async () => {
	const event = (
		id: string,
		over: Partial<ToolClientEvent> = {},
	): ToolClientEvent => ({
		id,
		at: "2026-10-12T10:00:00Z",
		by: "app",
		what: "read",
		thread: { id: "t1", title: `Thread ${id}` },
		count: 1,
		reason: null,
		...over,
	});
	const cursors: (string | undefined)[] = [];
	await open(client(), {
		"toolClients.manage.activity": ({ query }) => {
			cursors.push(query.cursor);
			return query.cursor
				? { events: [event("c")], next: null }
				: {
						events: [
							event("b", { at: "2026-10-11T10:00:00Z" }),
							event("a", { thread: null, by: "person", what: "stopped" }),
						],
						next: "page-2",
					};
		},
	});
	const rows = () =>
		[
			...get("app-activity").querySelectorAll('[data-testid^="app-event-"]'),
		].map((r) => r.getAttribute("data-testid"));
	await waitForUi(() => expect(rows()).toEqual(["app-event-b", "app-event-a"]));
	expect(text("app-event-b")).toContain("Thread b");
	expect(text("app-event-a")).toContain("Stopped");
	expect(text("app-event-a")).toContain("You");
	await click(get("app-activity-more"));
	await waitForUi(() =>
		expect(rows()).toEqual(["app-event-b", "app-event-a", "app-event-c"]),
	);
	expect(cursors).toEqual([undefined, "page-2"]);
	expect(all("app-activity-more")).toEqual([]);
});

it("removes an app that is off, and Undo sends removed: false", async () => {
	// The toast layer looks its slot up as it mounts, in one pass with the Toaster here.
	const slot = document.body.appendChild(document.createElement("div"));
	slot.id = TOAST_SLOT_ID;
	onTestFinished(() => slot.remove());
	const removed = record({ removed: true });
	await open(client({ state: "off", offReason: "disconnected" }), {
		"toolClients.manage.setRemoved": removed.route,
	});
	await click(get("app-remove"));
	await waitForUi(() => void button("Undo"));
	expect(removed.seen.map((r) => r.body)).toStrictEqual([{ removed: true }]);
	await click(button("Undo"));
	await waitForUi(() => expect(removed.seen).toHaveLength(2));
	expect(removed.seen[1]?.params).toEqual({ id: "app-1" });
	expect(removed.seen[1]?.body).toStrictEqual({ removed: false });
});

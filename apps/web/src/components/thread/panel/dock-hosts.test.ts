// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it } from "vitest";
import { closeHost, openHost } from "@/lib/host/paired-hosts";
import { createHostQueryClient } from "@/lib/host/query-client";
import type { AnyHost } from "@/lib/host/session";
import { createDock, type DockStore } from "./dock-store";

const openA = () =>
	openHost({ id: "a", epoch: "e1", base: "/api/hosts/a" });
const openB = () =>
	openHost({ id: "b", epoch: "e1", base: "/api/hosts/b" });

const dockOn = (host: AnyHost) =>
	createDock({
		host,
		threadId: "t1",
		glances: () => false,
		title: (t) => t.key ?? t.type,
	});

const openFile = (dock: DockStore, key: string) =>
	dock.open({ type: "file", key, from: "key" });

/** Three tabs with the middle one active, so neither end can stand in for it. */
function fill(dock: DockStore, name: string) {
	const first = openFile(dock, `${name}-1.ts`);
	const middle = openFile(dock, `${name}-2.ts`);
	const last = openFile(dock, `${name}-3.ts`);
	dock.show(middle);
	return {
		tabs: [
			{ id: first, type: "file", key: `${name}-1.ts` },
			{ id: middle, type: "file", key: `${name}-2.ts` },
			{ id: last, type: "file", key: `${name}-3.ts` },
		],
		active: middle,
	};
}

const held = (host: AnyHost) => {
	const { tabs, active } = dockOn(host).view();
	return { tabs, active };
};
const nothing = { tabs: [], active: null };

afterEach(() => {
	closeHost("a");
	closeHost("b");
	localStorage.clear();
});

describe("a thread's panel layout on two hosts with the same thread id", () => {
	it("tabs opened on one host are not on the others, and each host's come back whole in a new dock", () => {
		const onA = fill(dockOn(openA()), "a");
		expect(held(createHostQueryClient())).toEqual(nothing);
		expect(held(openB())).toEqual(nothing);

		const onHome = fill(dockOn(createHostQueryClient()), "home");
		const onB = fill(dockOn(openB()), "b");

		// A reload: every host gets a new query client.
		closeHost("a");
		closeHost("b");
		expect(held(openA())).toEqual(onA);
		expect(held(createHostQueryClient())).toEqual(onHome);
		expect(held(openB())).toEqual(onB);
	});

	it("closing a tab on host A leaves home's saved layout exactly as it was", () => {
		const home = createHostQueryClient();
		const onHome = fill(dockOn(home), "home");
		const dockA = dockOn(openA());
		const onA = fill(dockA, "a");
		const before = localStorage.getItem("pl.panel.dock.t1");

		dockA.close([onA.active]);

		expect(dockA.view().tabs).toEqual([onA.tabs[0], onA.tabs[2]]);
		expect(localStorage.getItem("pl.panel.dock.t1")).toBe(before);
		expect(JSON.parse(before ?? "null")).toEqual({
			v: 1,
			tabs: onHome.tabs,
			dock: null,
			active: onHome.active,
		});
	});

	it("a layout saved as pl.panel.dock.<threadId> before the page loads opens on home and not on host A", () => {
		const tabs = [
			{ id: "c", type: "changes" },
			{ id: "f", type: "file", key: "kept.ts" },
		];
		localStorage.setItem(
			"pl.panel.dock.t1",
			JSON.stringify({ v: 1, tabs, dock: null, active: "f" }),
		);

		expect(held(openA())).toEqual(nothing);
		expect(held(createHostQueryClient())).toEqual({ tabs, active: "f" });
	});
});

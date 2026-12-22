// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { surfaceEntries } from "@/components/kit/registry";
import { byId, counted, until } from "@/test/batch";
import { renderWithApp } from "@/test/render";
import { type MenuThread, useThreadCtx } from "./ThreadMenu";
import type { ThreadCtx } from "./thread.actions";

vi.setConfig({ testTimeout: 20_000 });
vi.mock("@tanstack/react-router", async (real) => ({
	...(await real<object>()),
	useNavigate: () => () => {},
}));

const thread: MenuThread = {
	id: "33333333-3333-4333-8333-333333333333",
	title: "Fix login",
	status: "completed",
	incidentId: null,
	scheduleId: null,
	repositoryId: null,
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
};

async function menu() {
	let ctx: ThreadCtx | undefined;
	function Probe() {
		const got = useThreadCtx(thread, { row: true, onSettle: () => {} });
		ctx = got.ctx;
		return got.dialog;
	}
	await renderWithApp(<Probe />, {
		api: {
			"operator.whoami": { via: "local", scopes: [], reason: null },
			"threads.countBatch": counted("delete", 1),
		},
	});
	const entries = (
		surface: "thread.header" | "thread.row",
		kind: "more" | "context",
	) =>
		surfaceEntries(surface, kind, ctx as ThreadCtx).flatMap((e) =>
			"separator" in e ? [] : [e],
		);
	return entries;
}

describe("Delete in a thread's menus", () => {
	it("is in the header menu and opens the delete dialog for that thread", async () => {
		const entries = await menu();
		const found = entries("thread.header", "more").filter(
			(e) => e.id === "delete",
		);
		expect(found.map((e) => [e.label, e.disabled ?? false])).toEqual([
			["Delete", false],
		]);
		expect(byId("delete-thread-dialog")).toBe(null);
		await act(async () => found[0]?.onSelect());
		await until(() => !!byId("delete-thread-dialog"));
		expect(byId("delete-thread-dialog")?.querySelector("h2")?.textContent).toBe(
			"Delete Fix login?",
		);
	});

	it("is not in the sidebar row's menus", async () => {
		const entries = await menu();
		for (const kind of ["more", "context"] as const) {
			const ids = entries("thread.row", kind).map((e) => e.id);
			expect([ids.includes("rename"), ids.includes("delete")]).toEqual([
				true,
				false,
			]);
		}
	});
});

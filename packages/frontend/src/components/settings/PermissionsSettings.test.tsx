// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Allowance } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { allowanceAnchor } from "@/lib/ask-lines";
import { PermissionsSettings } from "./PermissionsSettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const allowance = (id: string, over: Partial<Allowance>): Allowance => ({
	id,
	kind: "command",
	rule: "pnpm test",
	label: "pnpm test",
	place: { kind: "project", id: "p1", name: "ada/shop" },
	at: "2026-11-12T12:00:00.000Z",
	...over,
});
const api = vi.hoisted(() => ({ list: vi.fn(), remove: vi.fn() }));

vi.mock("@/lib/api/orpc-client", () => ({
	client: { allowances: { remove: api.remove } },
	orpc: {
		allowances: {
			list: {
				queryKey: () => ["allowances"],
				queryOptions: () => ({ queryKey: ["allowances"], queryFn: api.list }),
			},
		},
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({ harnesses: [], axes: {} }),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

const show = async () => {
	await act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<TooltipProvider>
					<PermissionsSettings />
				</TooltipProvider>
			</QueryClientProvider>,
		),
	);
	await act(async () => {
		await new Promise((r) => setTimeout(r, 0));
	});
};
const rows = () =>
	[...host.querySelectorAll('[data-testid="permissions-always-row"]')].map(
		(r) => r.textContent,
	);

it("lists what is always allowed with its project, and Remove takes one back", async () => {
	const tests = allowance("a1", {});
	const push = allowance("a2", {
		kind: "exact",
		rule: "h",
		label: "git push",
		place: { kind: "thread", id: "t1", name: "Release notes" },
	});
	api.list.mockResolvedValue([push, tests]);
	api.remove.mockResolvedValue([tests]);
	await show();
	expect(rows()).toEqual([
		"git pushRelease notesRemove",
		"Every pnpm test commandada/shopRemove",
	]);
	await act(async () => {
		host
			.querySelector<HTMLElement>('[data-testid="permissions-always-remove"]')
			?.click();
		await new Promise((r) => setTimeout(r, 0));
	});
	expect(api.remove).toHaveBeenCalledWith({ id: "a2" });
	expect(rows()).toEqual(["Every pnpm test commandada/shopRemove"]);
});

it("anchors each rule by its id, where a decided call's link lands", async () => {
	api.list.mockResolvedValue([allowance("a1", {})]);
	await show();
	expect(host.querySelector(`#${allowanceAnchor("a1")}`)?.textContent).toBe(
		"Every pnpm test commandada/shopRemove",
	);
});

it("says when nothing is always allowed", async () => {
	api.list.mockResolvedValue([]);
	await show();
	expect(host.textContent).toContain("Nothing yet");
	expect(rows()).toEqual([]);
});

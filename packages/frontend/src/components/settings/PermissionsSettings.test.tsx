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
	everywhere: false,
	at: "2026-11-12T12:00:00.000Z",
	...over,
});
const api = vi.hoisted(() => ({
	list: vi.fn(),
	remove: vi.fn(),
	setEverywhere: vi.fn(),
}));

vi.mock("@/lib/api/orpc-client", () => ({
	client: {
		allowances: { remove: api.remove, setEverywhere: api.setEverywhere },
	},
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

const tick = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const select = (at = 0) =>
	host.querySelectorAll<HTMLElement>(
		'[data-testid="permissions-always-place-select"]',
	)[at] as HTMLElement;
const open = async (at = 0) => {
	await act(async () => {
		select(at).dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
	});
};
const offered = () => [
	...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
];
const pick = async (label: string) => {
	await act(async () => {
		offered()
			.find((o) => o.textContent === label)
			?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
	});
	await tick();
};

it.each([
	["project", { kind: "project" as const, id: "p1", name: "ada/shop" }],
	["thread", { kind: "thread" as const, id: "t1", name: "Release notes" }],
])(
	"a %s's row chooses between its own name and every project, both ways",
	async (_kind, place) => {
		const own = allowance("a1", { place });
		const wide = { ...own, everywhere: true };
		api.list.mockResolvedValue([own]);
		api.setEverywhere.mockReset();
		api.setEverywhere.mockResolvedValueOnce([wide]);
		api.setEverywhere.mockResolvedValueOnce([own]);
		await show();
		expect(select().textContent).toBe(place.name);
		await open();
		expect(offered().map((o) => o.textContent)).toEqual([
			place.name,
			"Every project",
		]);
		await pick("Every project");
		expect(api.setEverywhere.mock.calls).toEqual([
			[{ id: "a1", everywhere: true }],
		]);
		expect(select().textContent).toBe("Every project");
		await open();
		await pick(place.name);
		expect(api.setEverywhere.mock.calls.at(-1)).toEqual([
			{ id: "a1", everywhere: false },
		]);
		expect(select().textContent).toBe(place.name);
	},
);

it("offers only Every project on a row whose project is gone, and can still remove it", async () => {
	api.list.mockResolvedValue([
		allowance("a1", {
			everywhere: true,
			place: { kind: "project", id: "p1", name: null },
		}),
	]);
	api.remove.mockReset();
	api.remove.mockResolvedValue([]);
	await show();
	expect(rows()).toEqual(["Every pnpm test commandEvery projectRemove"]);
	await open();
	expect(offered().map((o) => o.textContent)).toEqual(["Every project"]);
	await pick("Every project");
	await act(async () => {
		host
			.querySelector<HTMLElement>('[data-testid="permissions-always-remove"]')
			?.click();
	});
	await tick();
	expect(api.remove).toHaveBeenCalledWith({ id: "a1" });
	expect(rows()).toEqual([]);
});

it("says when nothing is always allowed", async () => {
	api.list.mockResolvedValue([]);
	await show();
	expect(host.textContent).toContain("Nothing yet");
	expect(rows()).toEqual([]);
});

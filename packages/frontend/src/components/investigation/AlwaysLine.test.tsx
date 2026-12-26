// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Allowance } from "@prismalens/contracts";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { AlwaysLine } from "./AlwaysLine";

const allowance = (over: Partial<Allowance>): Allowance => ({
	id: "11111111-1111-4111-8111-111111111111",
	kind: "command",
	rule: "npm test",
	label: "npm test",
	place: { kind: "project", id: "p1", name: "ada/shop" },
	everywhere: false,
	at: "2026-11-12T12:00:00.000Z",
	...over,
});
const thread = { kind: "thread" as const, id: "t1", name: "Release notes" };

async function draw(over: Partial<Allowance>) {
	const calls: unknown[] = [];
	const app = await renderWithApp(
		<ul>
			<AlwaysLine allowed={allowance(over)} />
		</ul>,
		{
			api: {
				"allowances.setEverywhere": (req) => {
					calls.push(["place", req.params.id, req.body]);
					return [];
				},
				"allowances.remove": (req) => {
					calls.push(["remove", req.params.id]);
					return [];
				},
			},
		},
	);
	const q = (id: string) =>
		app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	return { q, calls };
}

it.each([
	["a project's", {}, "Always allowed in this project: Every npm test command"],
	[
		"a thread's",
		{ place: thread },
		"Always allowed in this thread: Every npm test command",
	],
	[
		"an everywhere",
		{ everywhere: true },
		"Always allowed in every project: Every npm test command",
	],
	[
		"an exact",
		{ kind: "exact" as const, rule: "h", label: "git push origin main" },
		"Always allowed in this project: git push origin main",
	],
])("says what %s answer covers and where", async (_case, over, words) => {
	const { q } = await draw(over);
	expect(q("always-line")?.textContent).toBe(words);
});

it.each([
	["a project's", {}, "In every project", true],
	[
		"a project's everywhere",
		{ everywhere: true },
		"Only in this project",
		false,
	],
	[
		"a thread's everywhere",
		{ everywhere: true, place: thread },
		"Only in this thread",
		false,
	],
])(
	"%s line moves it from its button, and Undo takes it back",
	async (_case, over, name, everywhere) => {
		const { q, calls } = await draw(over);
		expect([
			q("always-line-place")?.getAttribute("aria-label"),
			q("always-line-undo")?.getAttribute("aria-label"),
		]).toEqual([name, "Undo"]);
		const id = allowance({}).id;
		await act(async () => q("always-line-place")?.click());
		await vi.waitFor(() =>
			expect(calls).toEqual([["place", id, { everywhere }]]),
		);
		await act(async () => q("always-line-undo")?.click());
		await vi.waitFor(() => expect(calls.at(-1)).toEqual(["remove", id]));
		expect(calls).toHaveLength(2);
	},
);

const menu = async (row: HTMLElement | null) => {
	await act(async () => {
		row?.dispatchEvent(
			new MouseEvent("contextmenu", {
				bubbles: true,
				cancelable: true,
				clientX: 10,
				clientY: 10,
			}),
		);
	});
	await vi.waitFor(() =>
		expect(document.querySelector('[role="menuitem"]')).not.toBeNull(),
	);
	return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

it.each([
	[0, {}, "In every project", ["place", { everywhere: true }]],
	[
		0,
		{ everywhere: true },
		"Only in this project",
		["place", { everywhere: false }],
	],
	[1, {}, "In every project", ["remove"]],
] as const)(
	"offers both on a right-click, and item %s acts (%j)",
	async (pick, over, move, [what, body]) => {
		const { q, calls } = await draw(over);
		const items = await menu(q("always-line"));
		expect(items.map((i) => i.textContent)).toEqual([move, "Undo"]);
		await act(async () => items[pick]?.click());
		const id = allowance({}).id;
		await vi.waitFor(() =>
			expect(calls).toEqual([body ? [what, id, body] : [what, id]]),
		);
	},
);

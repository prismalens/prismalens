// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChangesAgainst, DiffScope, RunWorkspace } from "@prismalens/wire";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { DiffSurface } from "./DiffSurface";

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const MAIN: ChangesAgainst = { name: "main", picked: false, contained: false };
const BASES = {
	automatic: "main",
	branches: [
		{ name: "release/1.0", remote: false },
		{ name: "dev", remote: true },
		{ name: "main", remote: false },
	],
	more: false,
};

const changes = (
	against?: ChangesAgainst | null,
	scope: DiffScope = "all",
) => ({
	repos: [
		{
			state: "ok",
			repo: "repo",
			files: [],
			additions: 0,
			deletions: 0,
			scoped: { scope, turn: null, turns: [], interrupted: [], against },
		},
	],
});

async function show(
	api: {
		changes: () => unknown;
		bases?: (req: ApiRequest) => unknown;
		setBase?: (req: ApiRequest) => unknown;
	},
	scope: DiffScope = "all",
) {
	const app = await renderWithApp(
		<DiffSurface
			runId="run-1"
			threadId="run-1"
			live={false}
			workspace={{ layout: "single", cwd: "/w", repos: [] } as RunWorkspace}
			search={{ scope }}
			onSearch={() => {}}
		/>,
		{
			api: {
				"threadRuns.getChanges": api.changes,
				...(api.bases ? { "threadRuns.getChangesBases": api.bases } : {}),
				...(api.setBase ? { "threadRuns.setChangesBase": api.setBase } : {}),
			},
		},
	);
	await until(() => find("diff-empty") !== null);
	return app;
}

// No gap between ticks: a query that lands outside act warns and fails CI.
async function until(done: () => boolean) {
	for (let i = 0; i < 100; i++) {
		await act(async () => {
			await vi.dynamicImportSettled();
			await new Promise((r) => setTimeout(r, 0));
		});
		if (done()) return;
	}
	throw new Error(`The page never got there: ${document.body.textContent}`);
}

const find = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => find(id)?.textContent;
/** The loaded picker's button, not the words drawn while its code loads. */
const button = () =>
	document.querySelector<HTMLButtonElement>(
		'button[data-testid="changes-base"]',
	);
const rows = () =>
	Array.from(
		document.querySelectorAll(
			'[data-testid="changes-base-list"] [role="option"]',
		),
		(row) => row.textContent,
	);
const press = (el: HTMLElement | null) => {
	if (!el) throw new Error("Nothing to press");
	return act(async () => el.click());
};
async function open() {
	await until(() => button()?.disabled === false);
	await press(button());
}

it.each([
	["vs main", MAIN],
	["vs start", null],
])(
	"the button reads %s for what the changes are against",
	async (words, at) => {
		await show({ changes: () => changes(at) });
		await until(() => button() !== null);
		expect(button()?.textContent).toBe(words);
	},
);

it("This turn has no button, as its changes are against no branch", async () => {
	await show({ changes: () => changes(undefined, "turn") }, "turn");
	await until(() => true);
	expect(find("changes-base")).toBeNull();
});

it("the branches are asked for only once the button is pressed, and list under Automatic in their order", async () => {
	const asked: Pick<ApiRequest, "params" | "query">[] = [];
	await show({
		changes: () => changes(MAIN),
		bases: ({ params, query }) => {
			asked.push({ params, query });
			return BASES;
		},
	});
	await until(() => button() !== null);
	expect(asked).toEqual([]);

	await open();
	await until(() => rows().length === 4);
	expect(rows()).toEqual(["Automatic (main)", "release/1.0", "dev", "main"]);
	expect(asked).toEqual([{ params: { id: "run-1" }, query: { repo: "repo" } }]);
});

it("picking a branch or Automatic sends the choice, then reads the changes again and names the new branch", async () => {
	let against = MAIN;
	const sent: Pick<ApiRequest, "params" | "body">[] = [];
	const app = await show({
		changes: () => changes(against),
		bases: () => BASES,
		setBase: ({ params, body }) => {
			sent.push({ params, body });
			const { branch } = body as { branch: string | null };
			against = branch ? { ...MAIN, name: branch, picked: true } : MAIN;
			return { branch };
		},
	});
	const reads = () =>
		app.calls.filter((c) => c === "threadRuns.getChanges").length;

	await open();
	await until(() => rows().length === 4);
	expect(reads()).toBe(1);
	await press(find("picker-option-release/1.0"));
	await until(() => button()?.textContent === "vs release/1.0");
	expect(reads()).toBe(2);

	await open();
	await until(() => rows().length === 4);
	await press(find("changes-base-automatic"));
	await until(() => button()?.textContent === "vs main");
	expect(reads()).toBe(3);

	expect(sent).toEqual([
		{ params: { id: "run-1" }, body: { repo: "repo", branch: "release/1.0" } },
		{ params: { id: "run-1" }, body: { repo: "repo", branch: null } },
	]);
});

it("a typed search goes to the server, and its rows show even when their names lack the typed text", async () => {
	const queries: Record<string, string>[] = [];
	await show({
		changes: () => changes(MAIN),
		bases: ({ query }) => {
			queries.push(query);
			return query.query
				? { ...BASES, branches: [{ name: "release/1.0", remote: false }] }
				: BASES;
		},
	});
	await open();
	await until(() => rows().length === 4);

	const field = find("picker-search");
	if (!field) throw new Error("No branch search");
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(field, "zzz");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await until(() => rows().join() === "release/1.0");

	expect(rows()).toEqual(["release/1.0"]);
	expect(queries.at(-1)).toEqual({ repo: "repo", query: "zzz" });
});

it.each([
	[true, "Everything here is already in main"],
	[false, "No changes here"],
])("an empty list with contained %s says %s", async (contained, words) => {
	await show({ changes: () => changes({ ...MAIN, contained }) });
	expect(text("diff-empty")).toBe(words);
});

it("a picked branch that is gone is named, with the branch compared with instead", async () => {
	await show({
		changes: () => changes({ ...MAIN, gone: "release/0.5" }),
	});
	expect(text("changes-base-gone")).toBe(
		"release/0.5 no longer exists, so this compares with main.",
	);
});

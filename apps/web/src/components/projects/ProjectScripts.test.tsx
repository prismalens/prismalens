// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectScript,
	ProjectSettings,
	ProjectValues,
	Repository,
} from "@prismalens/wire";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectScripts } from "./ProjectScripts";

const ID = "00000000-0000-4000-8000-000000000001";
const MEMBER = "00000000-0000-4000-8000-000000000002";

const PROJECT = {
	id: ID,
	sourceKind: "folder",
	plain: false,
} as Repository;

const SEED: ProjectScript = {
	id: "s-1",
	runner: "custom",
	name: "Seed",
	command: "make seed",
	windows: "make.exe seed",
	line: "make.exe seed",
	folder: { memberId: MEMBER, path: "db" },
	moments: ["worktree-made", "worktree-removed"],
};
const SERVE: ProjectScript = {
	id: "s-2",
	runner: "custom",
	name: "Serve",
	command: "pnpm dev",
	line: "pnpm dev",
};
/** Saved with no command for this computer, and taken from the app's settings. */
const SETUP: ProjectScript = {
	id: "setup",
	runner: "custom",
	name: "Setup",
	command: "pnpm install",
	moments: ["worktree-made"],
	inherited: true,
};
const DECLARED: ProjectScript = {
	runner: "pnpm",
	name: "lint",
	command: "pnpm lint",
};

const NONE: ProjectValues = {
	location: null,
	setup: {},
	teardown: {},
	copyIn: [],
	submodules: "skip",
	branchPrefix: "",
	workIn: "worktree",
};

interface Start {
	scripts?: ProjectScript[];
	canEdit?: boolean;
	app?: Partial<ProjectValues>;
	override?: ProjectSettings["override"];
	unreadable?: ProjectSettings["unreadable"];
	unreadableScripts?: string[];
	missing?: boolean;
	project?: Partial<Repository>;
	terminal?: boolean;
}

/** Its own loop: `vi.waitFor` giving up mid-`act` leaves React unable to draw in later tests. */
async function until(check: () => void) {
	const deadline = performance.now() + 4000;
	for (;;) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 5));
		});
		try {
			return check();
		} catch (error) {
			if (performance.now() > deadline) throw error;
		}
	}
}

let leave: (() => void) | undefined;
// The page is still mounted here, so what the store tells it is drawn inside an act.
afterEach(async () => {
	await act(async () => {
		for (const t of terminalStore.get().tabs) terminalStore.closeTab(t.id);
		leave?.();
		leave = undefined;
	});
});

async function scripts({
	scripts: listed = [SEED, SERVE],
	canEdit = true,
	app = {},
	override = {},
	unreadable,
	unreadableScripts,
	missing = false,
	project = {},
	terminal = true,
}: Start = {}) {
	leave = terminalStore.registerHost();
	const server = {
		patches: [] as unknown[],
		removed: [] as unknown[],
		updated: [] as unknown[],
	};
	const rendered = await renderWithApp(
		<ProjectScripts project={{ ...PROJECT, ...project }} />,
		{
			api: {
				"repositories.scripts": { scripts: listed },
				"projectSettings.get": {
					id: ID,
					revision: 7,
					app: { ...NONE, ...app },
					override,
					unreadable,
					unreadableScripts,
					effective: { ...NONE, ...app, ...override },
					members: [{ id: MEMBER, relative: "api", path: "/work/shop/api" }],
					missing,
					canEdit,
				},
				"projectSettings.update": ({ params, body }: ApiRequest) => {
					server.patches.push({ params, body });
					const { reset = [] } = body as { reset?: string[] };
					return {
						id: ID,
						revision: 8,
						app: { ...NONE, ...app },
						override: {},
						unreadable: unreadable?.filter((k) => !reset.includes(k)),
						unreadableScripts,
						effective: { ...NONE, ...app },
						members: [],
						missing,
						canEdit,
					};
				},
				"repositories.updateScript": ({ params, body }: ApiRequest) => {
					server.updated.push({ params, body });
					return { scripts: listed };
				},
				"repositories.removeScript": ({ params }: ApiRequest) => {
					server.removed.push(params);
					return { scripts: [] };
				},
				"terminal.availability": terminal
					? { available: true }
					: { available: false, reason: "not-host" },
			},
		},
	);
	const settle = async () => {
		await act(async () => {
			await vi.dynamicImportSettled();
			await new Promise((r) => setTimeout(r, 0));
		});
		await until(() =>
			expect(
				rendered.queryClient.isFetching() + rendered.queryClient.isMutating(),
			).toBe(0),
		);
	};
	await until(() =>
		expect([...rendered.calls].sort()).toEqual(
			expect.arrayContaining(["projectSettings.get", "repositories.scripts"]),
		),
	);
	await settle();
	const all = (id: string, within: ParentNode = document) => [
		...within.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	const rows = () => all("project-script");
	const row = (n: number) => rows()[n] as HTMLElement;
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
		await settle();
	};
	const items = () => [
		...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
	];
	/** A row's ⋯ menu; a menu's trigger opens on the press. */
	const menu = async (n: number) => {
		await act(async () => {
			all("project-script-more", row(n))[0]?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
		});
		await until(() => expect(items().length).toBeGreaterThan(0));
		return items().map((i) => i.textContent);
	};
	const pick = (word: string) =>
		click(items().find((i) => i.textContent === word));
	const asked = (route: string) =>
		rendered.calls.filter((c) => c === route).length;
	return { ...rendered, server, all, rows, row, click, menu, pick, asked };
}

/** A row's words: its name, then when, where and what it runs, then where it comes from. */
const words = (row: HTMLElement) => {
	const [name, meta] =
		row.querySelector(":scope > span > span")?.children ?? [];
	return [
		name?.textContent,
		row.querySelector('[data-testid="project-script-when"]')?.textContent ??
			null,
		[...(meta?.children ?? [])]
			.filter((c) => !c.matches('[data-testid="project-script-when"]'))
			.map((c) => c.textContent),
		row.textContent?.includes("From Runs settings"),
	];
};

describe("a project's saved commands", () => {
	it("lists each with its moments, where it runs, the line for this computer and where it comes from", async () => {
		const p = await scripts({ scripts: [SEED, SERVE, SETUP, DECLARED] });
		expect(p.all("project-scripts")).toHaveLength(1);
		expect(p.rows().map(words)).toEqual([
			[
				"Seed",
				"When a worktree is made, Before a worktree is removed",
				["api/db", "make.exe seed"],
				false,
			],
			["Serve", null, ["pnpm dev"], false],
			["Setup", "When a worktree is made", ["pnpm install"], true],
		]);
	});

	it("plays this computer's line by its id, and offers no play or Run with none", async () => {
		const p = await scripts({ scripts: [SEED, SETUP] });
		expect(p.rows().map((r) => p.all("script-play", r).length)).toEqual([1, 0]);
		await p.click(p.all("script-play", p.row(0))[0]);
		expect(
			terminalStore.get().tabs.map((t) => [t.title, t.starting, t.scriptId]),
		).toEqual([["Seed", "make.exe seed", "s-1"]]);
		expect(await p.menu(1)).toEqual(["Copy command", "Edit…", "Remove…"]);
	});

	it.each([
		["a device that opens no terminal", { terminal: false }],
		["a project whose folder is gone", { missing: true }],
		["a git URL project", { project: { sourceKind: "url" as const } }],
	])("offers no play on %s", async (_name, start) => {
		const p = await scripts(start);
		expect(p.rows()).toHaveLength(2);
		expect(p.all("script-play")).toEqual([]);
	});

	it("opens an empty form on Add script, and a filled one on Edit", async () => {
		const p = await scripts();
		const field = (id: string) =>
			(p.all(id)[0] as HTMLInputElement | undefined)?.value;
		await p.click(p.all("project-add-script")[0]);
		await until(() => expect(field("script-name")).toBe(""));
		await p.click(
			[...document.querySelectorAll("button")].find(
				(b) => b.textContent === "Cancel",
			),
		);
		await until(() => expect(p.all("script-dialog")).toEqual([]));
		await p.menu(1);
		await p.pick("Edit…");
		await until(() => expect(field("script-name")).toBe("Serve"));
		expect(field("script-command")).toBe("pnpm dev");
	});

	it("lets a device that cannot edit neither add, edit nor remove one", async () => {
		const p = await scripts({ canEdit: false });
		expect(p.rows()).toHaveLength(2);
		expect(p.all("project-add-script")).toEqual([]);
		expect(await p.menu(1)).toEqual(["Run", "Copy command"]);
	});

	const CLEANUP: ProjectScript = {
		...SETUP,
		id: "teardown",
		name: "Cleanup",
		moments: ["worktree-removed"],
	};
	const LAST: ProjectScript = { ...SERVE, id: "s-3", name: "Test" };
	const moves = (words: (string | null)[]) =>
		words.filter((w) => w?.startsWith("Move"));

	it.each([
		[0, "Setup", []],
		[1, "Seed", ["Move down"]],
		[2, "Serve", ["Move up", "Move down"]],
		[3, "Test", ["Move up"]],
		[4, "Cleanup", []],
	])(
		"offers row %i, %s, a move only towards another of the project's own scripts",
		async (n, name, offered) => {
			const p = await scripts({
				scripts: [SETUP, SEED, SERVE, LAST, CLEANUP],
			});
			expect(words(p.row(n))[0]).toBe(name);
			expect(moves(await p.menu(n))).toEqual(offered);
		},
	);

	it("offers no move to the only script of the project's own", async () => {
		const p = await scripts({ scripts: [SETUP, SERVE, CLEANUP] });
		expect(moves(await p.menu(1))).toEqual([]);
	});

	it.each([
		["Move up", 0],
		["Move down", 2],
	])(
		"sends the script's full values and its new place among its own on %s",
		async (word, to) => {
			const middle = { ...SEED, id: "s-9", name: "Migrate" };
			const p = await scripts({ scripts: [SETUP, SERVE, middle, LAST] });
			await p.menu(2);
			await p.pick(word);
			await until(() => expect(p.server.updated).toHaveLength(1));
			expect(p.server.updated).toStrictEqual([
				{
					params: { id: ID, scriptId: "s-9" },
					body: {
						name: "Migrate",
						command: "make seed",
						windows: "make.exe seed",
						folder: { memberId: MEMBER, path: "db" },
						moments: ["worktree-made", "worktree-removed"],
						to,
					},
				},
			]);
		},
	);

	it("shows no section with nothing saved and no right to edit", async () => {
		const p = await scripts({ scripts: [DECLARED], canEdit: false });
		expect(p.all("project-scripts")).toEqual([]);
		expect(p.container.textContent).toBe("");
	});

	it("keeps the section with Add script for an editor with nothing saved", async () => {
		const p = await scripts({ scripts: [] });
		expect(p.all("project-scripts")).toHaveLength(1);
		expect(p.all("project-add-script")).toHaveLength(1);
		expect(p.rows()).toEqual([]);
	});

	it("reads the settings and the scripts again once one is removed", async () => {
		const p = await scripts();
		const before = [
			p.asked("projectSettings.get"),
			p.asked("repositories.scripts"),
		];
		await p.menu(1);
		await p.pick("Remove…");
		await until(() =>
			expect(p.all("script-remove", document.body)).toHaveLength(1),
		);
		expect(p.all("script-remove", document.body)[0]?.textContent).toContain(
			"The project stops listing it. Nothing else changes.",
		);
		expect(p.server.removed).toEqual([]);
		await p.click(p.all("script-remove-ok", document.body)[0]);
		await until(() => expect(p.server.removed).toHaveLength(1));
		expect(p.server.removed).toEqual([{ id: ID, scriptId: "s-2" }]);
		await until(() =>
			expect([
				p.asked("projectSettings.get"),
				p.asked("repositories.scripts"),
			]).toEqual(before.map((n) => n + 1)),
		);
	});
});

it("says a script that runs by itself no longer does once removed", async () => {
	const p = await scripts();
	await p.menu(0);
	await p.pick("Remove…");
	await until(() =>
		expect(p.all("script-remove", document.body)).toHaveLength(1),
	);
	expect(p.all("script-remove", document.body)[0]?.textContent).toContain(
		"The project stops listing it and no longer runs it by itself.",
	);
});

describe("a saved script that can't be read", () => {
	it("is listed as not running, and a command of the project's own goes by resetting it", async () => {
		const p = await scripts({
			scripts: [],
			override: { setup: {} },
			unreadable: ["setup", "copyIn"],
			unreadableScripts: ["Deploy"],
		});
		const why = "Can't be read, so it does not run";
		expect(p.all("project-script-out").map((r) => r.textContent)).toEqual([
			`Setup${why}Clear`,
			`Deploy${why}`,
		]);
		await p.click(document.querySelector('button[aria-label="Clear Setup"]'));
		await until(() =>
			expect(p.server.patches).toEqual([
				{ params: { id: ID }, body: { revision: 7, reset: ["setup"] } },
			]),
		);
		await until(() =>
			expect(p.all("project-script-out").map((r) => r.textContent)).toEqual([
				`Deploy${why}`,
			]),
		);
	});
});

describe("an app command this project leaves out", () => {
	const APP = { setup: { posix: "pnpm install" }, teardown: { windows: "x" } };
	const out = (p: Awaited<ReturnType<typeof scripts>>) =>
		p.all("project-script-out").map((r) => r.textContent);

	it("lists a blanked Setup and Cleanup as left out", async () => {
		const p = await scripts({
			app: APP,
			override: { setup: {}, teardown: { posix: " " } },
		});
		expect(out(p)).toEqual([
			"SetupLeft outFrom Runs settingsPut back",
			"CleanupLeft outFrom Runs settingsPut back",
		]);
	});

	it.each([
		["the app has no such command", { override: { setup: {}, teardown: {} } }],
		["the project has not blanked it", { app: APP }],
		[
			"the project has a command of its own",
			{ app: APP, override: { setup: { posix: "make" } } },
		],
	])("lists none where %s", async (_name, start) => {
		const p = await scripts(start);
		expect(p.rows()).toHaveLength(2);
		expect(out(p)).toEqual([]);
	});

	it.each([
		["Setup", "setup"],
		["Cleanup", "teardown"],
	])(
		"puts %s back by resetting it at the settings' revision, then reads the scripts again",
		async (name, key) => {
			const p = await scripts({ app: APP, override: { [key]: {} } });
			const before = p.asked("repositories.scripts");
			await p.click(
				document.querySelector(`button[aria-label="Put back ${name}"]`),
			);
			await until(() => expect(p.server.patches).toHaveLength(1));
			expect(p.server.patches).toEqual([
				{ params: { id: ID }, body: { revision: 7, reset: [key] } },
			]);
			await until(() =>
				expect(p.asked("repositories.scripts")).toBe(before + 1),
			);
		},
	);

	it("offers no Put back to a device that cannot edit", async () => {
		const p = await scripts({
			app: APP,
			override: { setup: {} },
			canEdit: false,
		});
		expect(out(p)).toEqual(["SetupLeft outFrom Runs settings"]);
	});
});

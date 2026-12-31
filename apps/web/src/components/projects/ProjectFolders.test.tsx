// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	GitAccess,
	ProjectMember,
	ProjectPlace,
	ProjectSettings,
	Repository,
} from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	SCAN_EVERY_MS,
	useProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ProjectFolders } from "./ProjectFolders";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
}));

const ID = "00000000-0000-4000-8000-000000000001";
const MEMBER = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const member = (
	n: number,
	path: string,
	over: Partial<ProjectMember> = {},
): ProjectMember => ({
	id: MEMBER(n),
	path,
	relative: path.split("/").slice(-2).join("/"),
	added: false,
	ignored: false,
	missing: false,
	destination: `d${n}`,
	override: {},
	place: { state: "here", branch: "main" },
	...over,
});

const project = (over: Partial<Repository> = {}) =>
	({
		id: ID,
		fullName: "shop",
		url: "C:/work/shop",
		subPath: null,
		sourceKind: "folder",
		plain: false,
		missing: false,
		syncError: null,
		place: { state: "here", branch: "main" },
		...over,
	}) as Repository;

const settings = (over: Partial<ProjectSettings> = {}): ProjectSettings => {
	const values = {
		location: null,
		setup: {},
		teardown: {},
		copyIn: [],
		submodules: "skip" as const,
		branchPrefix: "",
		workIn: "worktree" as const,
	};
	return {
		id: ID,
		revision: 5,
		override: {},
		app: values,
		effective: values,
		defaultLocation: "/default/worktrees",
		missing: false,
		members: [],
		partial: false,
		canEdit: true,
		...over,
	};
};

const LOCAL: GitAccess = { state: "local" };

const github = (name: string, branch = "main"): ProjectPlace => ({
	state: "here",
	branch,
	remote: {
		host: "github.com",
		name,
		url: `https://github.com/${name}`,
	},
});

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

/** Waits until no request has been in flight for several turns, so each answer is drawn. */
async function idle(client: { isFetching(): number }) {
	for (let quiet = 0; quiet < 5; ) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		quiet = client.isFetching() ? 0 : quiet + 1;
	}
}

/** The folder rows as they are drawn, with the word or the branch beside each name. */
const rows = (c: HTMLElement) =>
	Array.from(
		c.querySelectorAll('[data-testid="project-repository"]'),
		(row) => ({
			label: row.querySelector("span.text-body")?.textContent,
			word:
				row.querySelector('[data-testid="project-folder-word"]')?.textContent ??
				null,
			branch:
				row.querySelector('[data-testid="project-folder-branch"]')
					?.textContent ?? null,
		}),
	);

interface Start {
	project?: Partial<Repository>;
	members?: ProjectMember[];
	over?: Partial<ProjectSettings>;
	access?: GitAccess;
	owner?: boolean;
	refusal?: string | null;
	terminal?: boolean;
}

/** The folders of a project as its owner sees them, with every write recorded. */
async function folders({
	project: over = {},
	members = [],
	over: more = {},
	access = LOCAL,
	owner = true,
	refusal = null,
	terminal = false,
}: Start = {}) {
	const server = {
		members,
		revision: 5,
		added: [] as unknown[],
		writes: [] as { route: string; member?: string; body: unknown }[],
		opened: [] as { id: string; member?: string }[],
		started: [] as unknown[],
	};
	const view = () =>
		settings({
			canEdit: owner,
			members: server.members,
			revision: server.revision,
			...more,
		});
	const record =
		(route: string) =>
		({ params, body }: ApiRequest) => {
			server.writes.push({
				route,
				...(params.memberId ? { member: params.memberId } : {}),
				body,
			});
			return view();
		};
	const app = await renderWithApp(<ProjectFolders project={project(over)} />, {
		api: {
			"projectSettings.get": view,
			"projectSettings.scan": view,
			"projectSettings.addMember": ({ body }: ApiRequest) => {
				server.added.push(body);
				if (refusal) throw new Error(refusal);
				server.members = [
					...server.members,
					member(4, "/elsewhere/web", { added: true, relative: null }),
				];
				server.revision++;
				return view();
			},
			"projectSettings.removeMember": ({ params, body }: ApiRequest) => {
				server.writes.push({ route: "remove", member: params.memberId, body });
				server.members = server.members.filter((m) => m.id !== params.memberId);
				server.revision++;
				return view();
			},
			"projectSettings.updateMember": (req: ApiRequest) => {
				const ignored = (req.body as { ignored?: boolean }).ignored;
				if (ignored !== undefined)
					server.members = server.members.map((m) =>
						m.id === req.params.memberId ? { ...m, ignored } : m,
					);
				return record("update")(req);
			},
			"projectSettings.locate": record("locate"),
			"projectSettings.openFolder": ({ params, body }: ApiRequest) => {
				server.opened.push({
					id: params.id ?? "",
					...((body as { memberId?: string }).memberId
						? { member: (body as { memberId?: string }).memberId }
						: {}),
				});
				return { opened: true };
			},
			"repositories.startGit": ({ params }: ApiRequest) => {
				server.started.push(params.id);
				if (refusal) throw new Error(refusal);
				return {};
			},
			"sources.gitAccess": access,
			"sources.hostImages": { enabled: false },
			"operator.whoami": {
				via: "local",
				scopes: owner ? ["admin:access"] : [],
				reason: null,
			},
			"terminal.availability": terminal
				? { available: true, reason: null }
				: { available: false, reason: "not-host" },
			"settings.editors.list": { editors: [], default: null },
			"settings.threadContext.get": {},
			"repositories.pickFolderAvailable": { available: false },
			"repositories.browseFolders": ({ body }: ApiRequest) => ({
				ok: true,
				path: (body as { path?: string }).path ?? "/home",
				parent: null,
				git: false,
				entries: [],
				truncated: false,
			}),
		},
	});
	await idle(app.queryClient);
	const at = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const list = () => rows(app.container);
	const rowOf = (name: string) => {
		const found = Array.from(
			app.container.querySelectorAll<HTMLElement>(
				'[data-testid="project-repository"]',
			),
		).find((r) => r.querySelector("span.text-body")?.textContent === name);
		if (!found) throw new Error(`no folder ${name}`);
		return found;
	};
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
	};
	const type = async (el: Element | null | undefined, value: string) => {
		if (!el) throw new Error("nothing to type in");
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		await act(async () => {
			Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const enter = (el: Element | null | undefined) =>
		act(async () => {
			el?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
	const items = () => [
		...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
	];
	const words = () => items().map((i) => i.textContent);
	/** A row's ⋯ menu; a menu's trigger opens on the press. */
	const more_ = async (name: string) => {
		const trigger = rowOf(name).querySelector(
			'button[aria-label="Folder actions"]',
		);
		await act(async () => {
			trigger?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
		});
		await waitForUi(() => expect(items().length).toBeGreaterThan(0));
		return words();
	};
	const rightClick = async (name: string) => {
		await act(async () => {
			rowOf(name).dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
			);
		});
		await waitForUi(() => expect(items().length).toBeGreaterThan(0));
		return words();
	};
	const pick = (word: string) =>
		click(items().find((i) => i.textContent === word));
	const written = async (count: number) => {
		await until(() => expect(server.writes).toHaveLength(count));
		await until(() => expect(app.queryClient.isMutating()).toBe(0));
		await idle(app.queryClient);
	};
	/** Picks a folder through a Browse dialog, by typing it. */
	const choose = async (opener: Element | null, path: string) => {
		await click(opener);
		await until(() => expect(at("add-project-source")?.tagName).toBe("INPUT"));
		await type(at("add-project-source"), path);
		await click(at("add-project-submit"));
	};
	return {
		...app,
		server,
		at,
		list,
		rowOf,
		click,
		type,
		enter,
		items,
		more: more_,
		rightClick,
		pick,
		written,
		choose,
	};
}

/** A project holding itself and two repositories under it. */
const SEVERAL = () => [
	member(1, "/work/shop", { relative: "" }),
	member(2, "/work/shop/api", {
		override: {
			setup: { posix: "make api" },
			teardown: { posix: "make clean" },
		},
	}),
	member(3, "/work/shop/web"),
];

describe("the folders a project holds", () => {
	it("names two repositories called api by their shortest distinct tails and says a missing one is not found", async () => {
		const p = await folders({
			members: [
				member(1, "/work/shop/api"),
				member(2, "/work/billing/api", {
					missing: true,
					place: { state: "gone", branch: null },
				}),
			],
		});
		expect(p.list()).toEqual([
			{ label: "shop/api", word: null, branch: "main" },
			{ label: "billing/api", word: "Not found", branch: null },
		]);
		expect(p.at("project-repositories-partial")).toBeNull();
	});

	it("says the list may be short when the scan was partial", async () => {
		const p = await folders({
			members: [member(1, "/work/shop/api")],
			over: { partial: true },
		});
		expect(p.at("project-repositories-partial")?.textContent).toBe(
			"Some folders could not be read, so this list may be short.",
		);
	});

	it("names a folder by its repository on the host when it opens alone", async () => {
		const p = await folders({
			members: [
				member(1, "/work/shop", {
					relative: "",
					place: github("acme/storefront"),
				}),
			],
		});
		expect(p.list().map((r) => r.label)).toEqual(["acme/storefront"]);
	});

	it("lists the project's own folder when it holds no repository", async () => {
		const p = await folders({ project: { plain: true } });
		expect(p.list().map((r) => r.label)).toEqual(["shop"]);
		expect(p.at("project-start-git")?.textContent).toBe("Start git here");
	});

	it.each([
		["a drive that is not connected", "away", "Drive not connected"],
		["a folder that is not there", "gone", "Not found"],
	] as const)("says %s in its word", async (_, state, word) => {
		const p = await folders({
			project: { place: { state, branch: null }, missing: true },
			over: { missing: true },
		});
		expect(p.list()).toEqual([{ label: "shop", word, branch: null }]);
		expect(p.at("project-locate")?.textContent).toBe("Find folder");
	});

	it('says "No commits yet" on git without a first commit, in place of its branch', async () => {
		const p = await folders({
			project: { place: { state: "here", branch: "main", empty: true } },
		});
		expect(p.list()).toEqual([
			{ label: "shop", word: "No commits yet", branch: null },
		]);
	});

	it.each([
		["signed-out", "Signed out"],
		["denied", "No access"],
		["read-only", "Read only"],
		["local", null],
	] as const)(
		"says %s access on the project's own row only",
		async (state, word) => {
			const p = await folders({
				members: SEVERAL(),
				access: { ...LOCAL, state },
			});
			expect(p.list().map((r) => r.word)).toEqual([word, null, null]);
		},
	);

	it.each([
		["a CLI", "gh", "sign-in-gh"],
		["no CLI", undefined, null],
	] as const)(
		"offers a way to sign in on a signed-out row, with %s",
		async (_, cli, testId) => {
			const p = await folders({
				access: { ...LOCAL, state: "signed-out", ...(cli ? { cli } : {}) },
			});
			const row = p.rowOf("shop");
			if (testId)
				expect(row.querySelector(`[data-testid^="${testId}"]`)).not.toBeNull();
			else
				expect(
					[...row.querySelectorAll("a")].map((a) => a.textContent),
				).toEqual(["Sign in"]);
		},
	);

	it("draws the token picker for a project whose credential problem is ambiguous", async () => {
		const p = await folders({
			project: {
				sourceKind: "url",
				url: "https://github.com/acme/api.git",
				credential: {
					source: "machine",
					label: "machine git",
					via: "helper",
					problem: {
						code: "ambiguous",
						message: "Two saved tokens match github.com; pick one.",
						candidates: [
							{ connectionId: "c1", label: "token A", fingerprint: "aaaa1111" },
							{ connectionId: "c2", label: "token B", fingerprint: "bbbb2222" },
						],
					},
				},
			},
		});
		expect(p.at("project-credential-picker")?.textContent).toBe("Auto");
		expect(p.at("project-credential-problem")?.textContent).toBe(
			"Two saved tokens match github.com; pick one.",
		);
	});
});

describe("starting git", () => {
	it("asks for git on the project when pressed", async () => {
		const p = await folders({ project: { plain: true } });
		await p.click(p.at("project-start-git"));
		await until(() => expect(p.server.started).toEqual([ID]));
	});

	it("shows the server's message under the row when refused", async () => {
		// The action reports a failure to the page too; the test DOM has no such global.
		vi.stubGlobal("reportError", vi.fn());
		const p = await folders({
			project: { plain: true },
			refusal: "Git is not installed.",
		});
		await p.click(p.at("project-start-git"));
		await until(() =>
			expect(p.container.querySelector('[role="alert"]')?.textContent).toBe(
				"Git is not installed.",
			),
		);
	});

	it("is not offered to a device that is not the host", async () => {
		const p = await folders({ project: { plain: true }, owner: false });
		expect(p.list()).toHaveLength(1);
		expect(p.at("project-start-git")).toBeNull();
	});
});

describe("a folder's menu", () => {
	it.each(["more", "rightClick"] as const)(
		"holds the same rows from %s: open, open in, copy, the host, its commands and leave out",
		async (how) => {
			const p = await folders({
				members: [
					member(1, "/work/shop", { relative: "" }),
					member(2, "/work/shop/api", { place: github("acme/api") }),
				],
			});
			expect(await p[how]("api")).toEqual([
				"Open folder",
				"Open in",
				"Copy path",
				"Open on GitHub",
				"Its own commands…",
				"Leave out",
			]);
		},
	);

	it("offers Remove from this project on an added or a lost repository, not on one found in the folder", async () => {
		const p = await folders({
			members: [
				...SEVERAL(),
				member(5, "/elsewhere/lib", { added: true, relative: null }),
				member(6, "/work/shop/old", {
					missing: true,
					place: { state: "gone", branch: null },
				}),
			],
		});
		expect(await p.more("api")).not.toContain("Remove from this project");
		await p.click(document.body);
		expect(await p.rightClick("lib")).toContain("Remove from this project");
		await p.click(document.body);
	});

	it("offers Remove from this project, and no Open folder, on a lost repository", async () => {
		const p = await folders({
			members: [
				...SEVERAL(),
				member(6, "/work/shop/old", {
					missing: true,
					place: { state: "gone", branch: null },
				}),
			],
		});
		expect(await p.more("old")).toEqual([
			"Copy path",
			"Its own commands…",
			"Leave out",
			"Remove from this project",
		]);
	});

	it("offers only what reads on a project holding only itself", async () => {
		const p = await folders({
			members: [member(1, "/work/shop", { relative: "" })],
		});
		expect(await p.more("shop")).toEqual([
			"Open folder",
			"Open in",
			"Copy path",
		]);
	});

	it("offers no leaving out, putting back or removing to a client that cannot edit", async () => {
		const p = await folders({
			members: [
				...SEVERAL(),
				member(4, "/work/shop/old", { ignored: true }),
				member(5, "/elsewhere/lib", { added: true, relative: null }),
			],
			owner: false,
		});
		expect(await p.more("lib")).toEqual(["Copy path", "Its own commands…"]);
		expect(p.at("project-add-folder")).toBeNull();
		expect(p.at("project-repository-restore")).toBeNull();
	});

	it("opens that repository's folder", async () => {
		const p = await folders({ members: SEVERAL() });
		await p.more("api");
		await p.pick("Open folder");
		await until(() =>
			expect(p.server.opened).toEqual([{ id: ID, member: MEMBER(2) }]),
		);
	});

	it("copies the folder's path", async () => {
		const write = vi.fn().mockResolvedValue(undefined);
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(write);
		const p = await folders({ members: SEVERAL() });
		await p.more("api");
		await p.pick("Copy path");
		await until(() =>
			expect(write).toHaveBeenCalledExactlyOnceWith("/work/shop/api"),
		);
	});

	it("opens the repository's page on its host", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const p = await folders({
			members: [
				member(1, "/work/shop", { relative: "" }),
				member(2, "/work/shop/api", { place: github("acme/api") }),
			],
		});
		await p.more("api");
		await p.pick("Open on GitHub");
		await until(() =>
			expect(open).toHaveBeenCalledExactlyOnceWith(
				"https://github.com/acme/api",
				"_blank",
				"noreferrer",
			),
		);
	});
});

describe("changing which folders a project holds", () => {
	const added = () => [
		member(1, "/work/shop", { relative: "" }),
		member(2, "/elsewhere/lib", { added: true, relative: null }),
	];

	it("posts the folder picked through Add repository and lists it", async () => {
		const p = await folders({ members: added() });
		await p.choose(p.at("project-add-folder"), "/elsewhere/web");
		await until(() =>
			expect(p.list().map((r) => r.label)).toEqual(["shop", "lib", "web"]),
		);
		expect(p.server.added).toStrictEqual([{ path: "/elsewhere/web" }]);
	});

	it("deletes the repository Remove from this project is picked on", async () => {
		const p = await folders({ members: added() });
		await p.more("lib");
		await p.pick("Remove from this project");
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{ route: "remove", member: MEMBER(2), body: { revision: 5 } },
		]);
		expect(p.list().map((r) => r.label)).toEqual(["shop"]);
	});

	it("shows the server's message when a folder is refused", async () => {
		const p = await folders({
			members: added(),
			refusal: "That folder is not a Git repository.",
		});
		await p.choose(p.at("project-add-folder"), "/elsewhere/notes");
		await until(() =>
			expect(p.at("add-project-error")?.textContent).toBe(
				"That folder is not a Git repository.",
			),
		);
		expect(p.list().map((r) => r.label)).toEqual(["shop", "lib"]);
	});

	it("clears a refused add's message once a removal goes through", async () => {
		const p = await folders({
			members: added(),
			refusal: "That folder is not a Git repository.",
		});
		await p.choose(p.at("project-add-folder"), "/elsewhere/notes");
		await until(() =>
			expect(p.at("add-project-error")?.textContent).toBe(
				"That folder is not a Git repository.",
			),
		);
		await p.click(
			Array.from(document.body.querySelectorAll("button")).find(
				(b) => b.textContent === "Cancel",
			),
		);
		await p.more("lib");
		await p.pick("Remove from this project");
		await p.written(1);
		expect(p.container.querySelector('[role="alert"]')).toBeNull();
	});
});

describe("leaving out, putting back and finding a repository", () => {
	const all = () => [
		...SEVERAL(),
		member(4, "/work/shop/old", { ignored: true }),
		member(5, "/work/shop/lost", {
			missing: true,
			place: { state: "gone", branch: null },
		}),
	];

	it("stands the repositories left out last as the page opens", async () => {
		const p = await folders({
			members: [member(4, "/work/shop/old", { ignored: true }), ...SEVERAL()],
		});
		expect(p.list().map((r) => r.label)).toEqual(["shop", "api", "web", "old"]);
		expect(p.list().at(-1)?.word).toBe("Left out");
	});

	it("sends the revision and ignored for Leave out, and keeps the row where it is", async () => {
		const p = await folders({ members: all() });
		const before = p.list().map((r) => r.label);
		await p.more("api");
		await p.pick("Leave out");
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{
				route: "update",
				member: MEMBER(2),
				body: { revision: 5, ignored: true },
			},
		]);
		await until(() =>
			expect(p.list().find((r) => r.label === "api")?.word).toBe("Left out"),
		);
		expect(p.list().map((r) => r.label)).toEqual(before);
	});

	it("sends ignored false for Put back on a repository left out", async () => {
		const p = await folders({ members: all() });
		const button = p
			.rowOf("old")
			.querySelector('[data-testid="project-repository-restore"]');
		expect(button?.textContent).toBe("Put back");
		await p.click(button);
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{
				route: "update",
				member: MEMBER(4),
				body: { revision: 5, ignored: false },
			},
		]);
	});

	it("sends the lost repository's memberId and the picked path on Find folder", async () => {
		const p = await folders({ members: all() });
		await p.choose(
			p.rowOf("lost").querySelector('[data-testid="project-locate"]'),
			"/moved/lost",
		);
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{ route: "locate", body: { memberId: MEMBER(5), path: "/moved/lost" } },
		]);
	});

	it("offers no Find folder to a device that cannot edit", async () => {
		const p = await folders({ members: all(), owner: false });
		expect(p.list()).toHaveLength(5);
		expect(p.at("project-locate")).toBeNull();
	});
});

describe("one repository's own commands", () => {
	/** Opens Its own commands… under one row and returns that list. */
	const commands = async (
		p: Awaited<ReturnType<typeof folders>>,
		name: string,
	) => {
		const before = p.container.querySelectorAll(
			'[data-testid="member-settings"]',
		).length;
		await p.more(name);
		await p.pick("Its own commands…");
		await until(() =>
			expect(
				p.container.querySelectorAll('[data-testid="member-settings"]'),
			).toHaveLength(before + 1),
		);
		return [
			...p.container.querySelectorAll<HTMLElement>(
				'[data-testid="member-settings"]',
			),
		].at(-1) as HTMLElement;
	};

	it.each([
		["setup", "Setup command on macOS and Linux", "make web", "make web"],
		[
			"teardown",
			"Teardown command on macOS and Linux",
			"make down",
			"make down",
		],
		["copyIn", "Add a file to copy", ".env", [".env"]],
	] as const)(
		"saves only %s, for that repository, on Enter",
		async (field, label, typed, sent) => {
			const p = await folders({ members: SEVERAL() });
			const own = await commands(p, "web");
			const input = own.querySelector(`[aria-label="${label}"]`);
			await p.type(input, typed);
			await p.enter(input);
			await p.written(1);
			expect(p.server.writes).toStrictEqual([
				{
					route: "update",
					member: MEMBER(3),
					body: {
						revision: 5,
						set: { [field]: field === "copyIn" ? sent : { posix: sent } },
					},
				},
			]);
		},
	);

	it("shows that repository's own values, and Reset sends reset for that field only", async () => {
		const p = await folders({ members: SEVERAL() });
		const own = await commands(p, "api");
		expect(
			own.querySelector<HTMLInputElement>(
				'[aria-label="Setup command on macOS and Linux"]',
			)?.value,
		).toBe("make api");
		await p.click(
			own.querySelector('[data-testid="member-setting-teardown-reset"]'),
		);
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{
				route: "update",
				member: MEMBER(2),
				body: { revision: 5, reset: ["teardown"] },
			},
		]);
	});

	it("counts a repository's empty setup as its own, over the project's", async () => {
		const values = settings().effective;
		const p = await folders({
			members: [
				member(1, ""),
				member(2, "/work/shop/api", { override: { setup: {} } }),
			],
			over: { effective: { ...values, setup: { posix: "make all" } } },
		});
		const own = await commands(p, "api");
		expect(
			own.querySelector<HTMLInputElement>(
				'[aria-label="Setup command on macOS and Linux"]',
			)?.value,
		).toBe("");
		expect(
			own.querySelector('[data-testid="member-setting-setup-reset"]')
				?.textContent,
		).toBe("Reset");
	});

	it("saves a command when focus leaves its row, not when it moves between its two fields, and keeps the draft over a re-read", async () => {
		const p = await folders({ members: SEVERAL() });
		const own = await commands(p, "web");
		const field = (label: string) =>
			own.querySelector<HTMLInputElement>(
				`[aria-label="${label}"]`,
			) as HTMLInputElement;
		const focus = (label: string) => act(async () => field(label).focus());
		await focus("Setup command on macOS and Linux");
		await p.type(field("Setup command on macOS and Linux"), "make");
		await focus("Setup command on Windows");
		await act(async () => {
			await p.queryClient.invalidateQueries();
		});
		await idle(p.queryClient);
		expect(p.server.writes).toStrictEqual([]);
		expect(field("Setup command on macOS and Linux").value).toBe("make");
		await focus("Teardown command on macOS and Linux");
		await p.written(1);
		expect(p.server.writes).toStrictEqual([
			{
				route: "update",
				member: MEMBER(3),
				body: { revision: 5, set: { setup: { posix: "make" } } },
			},
		]);
	});

	it("gives each repository's setting its own link target", async () => {
		const p = await folders({ members: SEVERAL() });
		await commands(p, "api");
		await commands(p, "web");
		const ids = Array.from(
			p.container.querySelectorAll('[data-testid="member-setting-setup"]'),
			(row) => (row.id ? row : row.querySelector("[id]"))?.id,
		);
		expect(ids).toEqual([
			`member-setting-setup-${MEMBER(2)}`,
			`member-setting-setup-${MEMBER(3)}`,
		]);
	});

	it("disables every control and offers no Reset to a device that cannot edit", async () => {
		const p = await folders({ members: SEVERAL(), owner: false });
		const own = await commands(p, "api");
		expect(
			Array.from(
				own.querySelectorAll<HTMLInputElement>("input, textarea"),
				(c) => c.disabled,
			),
		).toEqual([true, true, true, true, true]);
		expect(own.querySelectorAll('[data-testid$="-reset"]')).toHaveLength(0);
	});

	it("closes the commands of a repository once it is left out", async () => {
		const p = await folders({ members: SEVERAL() });
		await commands(p, "api");
		await p.more("api");
		await p.pick("Leave out");
		await p.written(1);
		await until(() => expect(p.at("member-settings")).toBeNull());
	});
});

function Held() {
	const { data } = useProjectSettings(ID);
	return (
		<output>{data ? `${data.revision} ${data.members[0]?.path}` : ""}</output>
	);
}

describe("looking for repositories while the page is open", () => {
	async function open(over: Partial<Repository>, canEdit = true) {
		// Only the minute interval is faked; React and the queries keep real time.
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const value = settings({ canEdit });
		const app = await renderWithApp(
			<ProjectFolders project={project(over)} />,
			{
				api: {
					"projectSettings.get": value,
					"projectSettings.scan": value,
					"sources.gitAccess": LOCAL,
					"sources.hostImages": { enabled: false },
					"operator.whoami": { via: "local", scopes: [], reason: null },
					"terminal.availability": { available: false, reason: "not-host" },
				},
			},
		);
		// Not vi.waitFor: under fake timers it moves the clock the test is measuring.
		await idle(app.queryClient);
		const scans = () =>
			app.calls.filter((c) => c === "projectSettings.scan").length;
		const advance = async (ms: number) => {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(ms);
			});
			await idle(app.queryClient);
		};
		return { scans, advance, calls: app.calls };
	}

	it("scans on open and again each 60 s for the owner", async () => {
		const p = await open({});
		expect(SCAN_EVERY_MS).toBe(60_000);
		expect(p.scans()).toBe(1);
		await p.advance(59_999);
		expect(p.scans()).toBe(1);
		await p.advance(1);
		expect(p.scans()).toBe(2);
		await p.advance(60_000);
		expect(p.scans()).toBe(3);
	});

	it.each([
		["a client that cannot edit", {}, false],
		["a git URL project", { sourceKind: "url" as const }, true],
	])("never scans for %s", async (_, over, canEdit) => {
		const p = await open(over, canEdit);
		await p.advance(180_000);
		expect(p.calls).toContain("projectSettings.get");
		expect(p.scans()).toBe(0);
	});

	it("does not let a scan with an older revision overwrite the settings held", async () => {
		let scans = 0;
		const app = await renderWithApp(
			<>
				<Held />
				<ProjectFolders project={project()} />
			</>,
			{
				api: {
					"projectSettings.get": settings({
						revision: 5,
						members: [member(1, "/work/new/api")],
					}),
					"projectSettings.scan": () => {
						scans++;
						return settings({
							revision: 4,
							members: [member(2, "/work/old/api")],
						});
					},
					"sources.gitAccess": LOCAL,
					"sources.hostImages": { enabled: false },
					"operator.whoami": { via: "local", scopes: [], reason: null },
					"terminal.availability": { available: false, reason: "not-host" },
				},
			},
		);
		await until(() => expect(scans).toBe(1));
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		expect(app.container.querySelector("output")?.textContent).toBe(
			"5 /work/new/api",
		);
	});

	it("shows loading while the folders are read", async () => {
		const app = await renderWithApp(<ProjectFolders project={project()} />, {
			api: {
				"projectSettings.get": () => new Promise(() => {}),
				"sources.gitAccess": LOCAL,
				"operator.whoami": { via: "local", scopes: [], reason: null },
			},
		});
		await until(() =>
			expect(
				app.container
					.querySelector('[data-testid="state-loading"]')
					?.getAttribute("aria-label"),
			).toBe("Loading"),
		);
	});

	it("does not let a read that answers an older revision overwrite a newer one held", async () => {
		let revision = 5;
		const app = await renderWithApp(<Held />, {
			api: {
				"projectSettings.get": () =>
					settings({
						revision,
						members: [member(1, `/work/r${revision}/api`)],
					}),
			},
		});
		await until(() =>
			expect(app.container.querySelector("output")?.textContent).toBe(
				"5 /work/r5/api",
			),
		);
		// The open's own reads must have landed, or one can settle over the 7 set below.
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		// A save answered 7 while this read was on its way with what the server held before it.
		app.queryClient.setQueryData(
			orpc.projectSettings.get.queryKey({ input: { id: ID } }),
			settings({ revision: 7, members: [member(1, "/work/r7/api")] }),
		);
		revision = 6;
		await act(async () => {
			await app.queryClient.refetchQueries();
		});
		// React Query tells React in a setTimeout batch, which a fake fetch's microtasks can outrun.
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		expect(
			app.queryClient.getQueryData<ProjectSettings>(
				orpc.projectSettings.get.queryKey({ input: { id: ID } }),
			)?.revision,
		).toBe(7);
		expect(app.container.querySelector("output")?.textContent).toBe(
			"7 /work/r7/api",
		);
	});
});

describe("Open terminal here on a repository's row", () => {
	let release = () => {};
	beforeEach(() => {
		release = terminalStore.registerHost();
	});
	afterEach(() =>
		act(async () => {
			release();
			for (const tab of terminalStore.get().tabs)
				terminalStore.closeTab(tab.id);
		}),
	);

	it("opens PrismaLens's terminal in that repository, not the project's folder", async () => {
		const p = await folders({ members: SEVERAL(), terminal: true });
		await until(async () =>
			expect(await p.more("api")).toContain("Open terminal here"),
		);
		await p.pick("Open terminal here");

		expect(terminalStore.get().tabs.map((t) => t.place)).toEqual([
			{ project: ID, member: MEMBER(2) },
		]);
		expect(p.server.opened).toEqual([]);
	});
});

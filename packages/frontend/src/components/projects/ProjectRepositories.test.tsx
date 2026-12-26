// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectKind,
	ProjectMember,
	ProjectSettings,
} from "@prismalens/contracts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	SCAN_EVERY_MS,
	useProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectRepositories, RepositoryList } from "./ProjectRepositories";

const ID = "00000000-0000-4000-8000-000000000001";

afterEach(() => {
	vi.useRealTimers();
});

const member = (
	n: number,
	path: string,
	over: Partial<ProjectMember> = {},
): ProjectMember => ({
	id: `00000000-0000-4000-8000-00000000000${n}`,
	path,
	relative: path.split("/").slice(-2).join("/"),
	added: false,
	ignored: false,
	missing: false,
	destination: `d${n}`,
	override: {},
	...over,
});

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
		grouped: false,
		lastRoots: null,
		partial: false,
		canEdit: true,
		...over,
	};
};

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

const rows = (c: HTMLElement) =>
	Array.from(
		c.querySelectorAll('[data-testid="project-repository"]'),
		(row) => ({
			label: row.querySelector("[data-row-label]")?.textContent,
			gone:
				row.querySelector('[data-testid="project-repository-missing"]')
					?.textContent ?? null,
		}),
	);

const byId = (c: HTMLElement, id: string) =>
	c.querySelector(`[data-testid="${id}"]`);

describe("RepositoryList", () => {
	it("names two repositories called api by their shortest distinct tails and marks a missing one", async () => {
		const app = await renderWithApp(
			<RepositoryList
				members={[
					member(1, "/work/shop/api"),
					member(2, "/work/billing/api", { missing: true }),
				]}
				settings={settings()}
				partial={false}
			/>,
		);
		expect(rows(app.container)).toEqual([
			{ label: "shop/api", gone: null },
			{ label: "billing/api", gone: "Folder gone" },
		]);
		expect(byId(app.container, "project-repositories-partial")).toBeNull();
	});

	it("says the list may be short when the scan was partial", async () => {
		const app = await renderWithApp(
			<RepositoryList
				members={[member(1, "/work/shop/api")]}
				settings={settings()}
				partial
			/>,
		);
		expect(
			byId(app.container, "project-repositories-partial")?.textContent,
		).toBe("Some folders could not be read, so this list may be short.");
	});

	it("lists a repository project whose only member is itself", async () => {
		const app = await renderWithApp(
			<RepositoryList
				members={[member(1, "/work/shop", { relative: "" })]}
				settings={settings()}
				partial={false}
			/>,
		);
		expect(rows(app.container)).toEqual([{ label: "shop", gone: null }]);
	});

	it('says "No repositories found" for a plain folder with none', async () => {
		const app = await renderWithApp(
			<RepositoryList members={[]} settings={settings()} partial={false} />,
		);
		const section = byId(app.container, "project-repositories");
		expect(section?.lastElementChild?.textContent).toBe(
			"No repositories found",
		);
		expect(rows(app.container)).toEqual([]);
	});
});

/** Waits until no request has been in flight for several turns, so each answer is drawn. */
async function idle(client: { isFetching(): number }) {
	for (let quiet = 0; quiet < 5; ) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		quiet = client.isFetching() ? 0 : quiet + 1;
	}
}

async function page(kind: ProjectKind, over: Partial<ProjectSettings> = {}) {
	// Only the minute interval is faked; React and the queries keep real time.
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	const app = await renderWithApp(<ProjectRepositories id={ID} kind={kind} />, {
		api: {
			"projectSettings.get": settings(over),
			"projectSettings.scan": settings(over),
		},
	});
	// Not vi.waitFor: under fake timers it moves the clock the test is measuring.
	await idle(app.queryClient);
	const count = (id: string) => app.calls.filter((c) => c === id).length;
	const advance = async (ms: number) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
		await idle(app.queryClient);
	};
	return { ...app, count, advance };
}

function Held() {
	const { data } = useProjectSettings(ID);
	return (
		<output>{data ? `${data.revision} ${data.members[0]?.path}` : ""}</output>
	);
}

describe("looking for repositories while the page is open", () => {
	it("scans on open and again each 60 s for the owner", async () => {
		const p = await page("folder");
		expect(SCAN_EVERY_MS).toBe(60_000);
		expect(p.count("projectSettings.scan")).toBe(1);
		await p.advance(59_999);
		expect(p.count("projectSettings.scan")).toBe(1);
		await p.advance(1);
		expect(p.count("projectSettings.scan")).toBe(2);
		await p.advance(60_000);
		expect(p.count("projectSettings.scan")).toBe(3);
	});

	it("never scans for a client that cannot edit", async () => {
		const p = await page("folder", { canEdit: false });
		await p.advance(180_000);
		expect(p.calls).toEqual(["projectSettings.get"]);
	});

	it("never scans a git URL project, even for the owner", async () => {
		const p = await page("remote");
		await p.advance(180_000);
		expect(p.calls).toEqual(["projectSettings.get"]);
		expect(p.container.innerHTML).toBe("");
	});

	it("does not let a scan with an older revision overwrite the settings held", async () => {
		let scans = 0;
		const app = await renderWithApp(
			<>
				<Held />
				<ProjectRepositories id={ID} kind="folder" />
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
				},
			},
		);
		await until(() => expect(scans).toBe(1));
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		expect(app.container.querySelector("output")?.textContent).toBe(
			"5 /work/new/api",
		);
	});
	it("shows loading while the repositories are read", async () => {
		const app = await renderWithApp(
			<ProjectRepositories id={ID} kind="folder" />,
			{
				api: { "projectSettings.get": () => new Promise(() => {}) },
			},
		);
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

/** The project's repositories as the owner sees them, with member writes recorded. */
async function members({
	canEdit = true,
	refusal = null as string | null,
} = {}) {
	const server = {
		members: [
			member(1, "/work/shop/api"),
			member(2, "/elsewhere/lib", { added: true, relative: null }),
			member(3, "/work/shop/old", { missing: true }),
		],
		revision: 5,
		added: [] as unknown[],
		removed: [] as string[],
	};
	const view = () =>
		settings({
			canEdit,
			members: server.members,
			revision: server.revision,
		});
	const app = await renderWithApp(<ProjectRepositories id={ID} kind="repo" />, {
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
				server.removed.push(
					`${params.id} ${params.memberId} ${(body as { revision: number }).revision}`,
				);
				server.members = server.members.filter((m) => m.id !== params.memberId);
				server.revision++;
				return view();
			},
			"operator.whoami": { via: "local", scopes: [], reason: null },
			"repositories.pickFolderAvailable": { available: false },
		},
	});
	await idle(app.queryClient);
	await until(() => expect(rows(app.container)).toHaveLength(3));
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
	};
	const at = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const addFolder = async (path: string) => {
		await click(at("project-add-folder"));
		await until(() => expect(at("add-project-source")?.tagName).toBe("INPUT"));
		const input = at("add-project-source") as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, path);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await click(at("add-project-submit"));
	};
	const removeButtons = () =>
		Array.from(
			app.container.querySelectorAll<HTMLElement>(
				'[data-testid="project-repository-remove"]',
			),
		);
	const labels = () => rows(app.container).map((r) => r.label);
	return { ...app, server, at, click, addFolder, removeButtons, labels };
}

describe("changing a project's repositories", () => {
	it("posts the folder picked through Add folder and lists it", async () => {
		const p = await members();
		await p.addFolder("/elsewhere/web");
		await until(() => expect(p.labels()).toEqual(["api", "lib", "old", "web"]));
		expect(p.server.added).toStrictEqual([{ path: "/elsewhere/web" }]);
	});

	it("offers Remove on an added and on a missing repository, not on one found in the folder", async () => {
		const p = await members();
		expect(p.removeButtons().map((b) => b.getAttribute("aria-label"))).toEqual([
			"Remove lib from this project",
			"Remove old from this project",
		]);
	});

	it("deletes the member Remove is pressed on", async () => {
		const p = await members();
		await p.click(p.removeButtons()[0]);
		await until(() => expect(p.labels()).toEqual(["api", "old"]));
		expect(p.server.removed).toEqual([
			`${ID} 00000000-0000-4000-8000-000000000002 5`,
		]);
	});

	it("shows the server's message when a folder is refused", async () => {
		const p = await members({
			refusal: "That folder is not a Git repository.",
		});
		await p.addFolder("/elsewhere/notes");
		await until(() =>
			expect(p.at("add-project-error")?.textContent).toBe(
				"That folder is not a Git repository.",
			),
		);
		expect(p.labels()).toEqual(["api", "lib", "old"]);
	});

	it("clears a refused add's message once a removal goes through", async () => {
		const p = await members({
			refusal: "That folder is not a Git repository.",
		});
		await p.addFolder("/elsewhere/notes");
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
		await p.click(p.removeButtons()[0]);
		await until(() => expect(p.labels()).toEqual(["api", "old"]));
		expect(p.container.querySelector('[role="alert"]')).toBeNull();
	});

	it("offers no Add folder and no Remove to a client that cannot edit", async () => {
		const p = await members({ canEdit: false });
		expect(p.labels()).toEqual(["api", "lib", "old"]);
		expect(p.at("project-add-folder")).toBeNull();
		expect(p.removeButtons()).toEqual([]);
	});
});

const MEMBER = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** A project of several repositories, with each member write recorded. */
async function several(
	list: ProjectMember[] = [
		member(1, "/work/shop", { relative: "" }),
		member(2, "/work/shop/api", {
			override: {
				setup: { posix: "make api" },
				teardown: { posix: "make clean" },
			},
		}),
		member(3, "/work/shop/web"),
		member(4, "/work/shop/old", { ignored: true }),
		member(5, "/work/shop/lost", { missing: true }),
	],
	canEdit = true,
) {
	const writes: {
		route: string;
		id: string;
		member?: string;
		body: unknown;
	}[] = [];
	const view = () => settings({ canEdit, members: list, revision: 9 });
	const record =
		(route: string) =>
		({ params, body }: ApiRequest) => {
			writes.push({
				route,
				id: params.id ?? "",
				...(params.memberId ? { member: params.memberId } : {}),
				body,
			});
			return view();
		};
	const app = await renderWithApp(<ProjectRepositories id={ID} kind="repo" />, {
		api: {
			"projectSettings.get": view,
			"projectSettings.scan": view,
			"projectSettings.updateMember": record("update"),
			"projectSettings.locate": record("locate"),
			"operator.whoami": { via: "local", scopes: [], reason: null },
			"repositories.pickFolderAvailable": { available: false },
		},
	});
	await idle(app.queryClient);
	await until(() => expect(rows(app.container)).toHaveLength(list.length));
	const rowOf = (name: string) => {
		const found = Array.from(
			app.container.querySelectorAll<HTMLElement>(
				'[data-testid="project-repository"]',
			),
		).find((r) => r.querySelector("[data-row-label]")?.textContent === name);
		if (!found) throw new Error(`no repository ${name}`);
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
	const written = async (count: number) => {
		await until(() => expect(writes).toHaveLength(count));
		await until(() => expect(app.queryClient.isMutating()).toBe(0));
		await idle(app.queryClient);
	};
	const buttons = (testId: string) =>
		Array.from(
			app.container.querySelectorAll(`[data-testid="${testId}"]`),
			(b) => b.getAttribute("aria-label") ?? b.textContent,
		);
	/** The next answer has this repository ignored. */
	const ignore = (path: string) => {
		list = list.map((m) => (m.path === path ? { ...m, ignored: true } : m));
	};
	return { ...app, writes, rowOf, click, type, written, buttons, ignore };
}

describe("ignoring, locating and commands of one repository", () => {
	it.each([
		["api", "Ignore", 2, true],
		["old", "Restore", 4, false],
	] as const)(
		"%s: %s sends the revision and ignored for that repository",
		async (name, word, n, ignored) => {
			const p = await several();
			const button = p
				.rowOf(name)
				.querySelector('[data-testid="project-repository-ignore"]');
			expect(button?.textContent).toBe(word);
			await p.click(button);
			await p.written(1);
			expect(p.writes).toStrictEqual([
				{
					route: "update",
					id: ID,
					member: MEMBER(n),
					body: { revision: 9, ignored },
				},
			]);
		},
	);

	it("Locate sends the missing repository's memberId and the picked path", async () => {
		const p = await several();
		await p.click(
			p
				.rowOf("lost")
				.querySelector('[data-testid="project-repository-locate"]'),
		);
		const at = (id: string) =>
			document.body.querySelector(`[data-testid="${id}"]`);
		await until(() => expect(at("add-project-source")?.tagName).toBe("INPUT"));
		await p.type(at("add-project-source"), "/moved/lost");
		await p.click(at("add-project-submit"));
		await p.written(1);
		expect(p.writes).toStrictEqual([
			{
				route: "locate",
				id: ID,
				body: { memberId: MEMBER(5), path: "/moved/lost" },
			},
		]);
	});

	it.each([
		["setup", "Setup command on macOS and Linux", "make web", "make web"],
		[
			"teardown",
			"Teardown command on macOS and Linux",
			"make down",
			"make down",
		],
		["copyIn", "Files to copy in", ".env", [".env"]],
	] as const)(
		"Commands saves only %s, for that repository",
		async (field, label, typed, sent) => {
			const p = await several();
			const row = p.rowOf("api");
			await p.click(
				row.querySelector('[data-testid="project-repository-commands"]'),
			);
			expect(
				Array.from(
					p.container.querySelectorAll('[data-testid="member-settings"]'),
					(m) => row.contains(m),
				),
			).toEqual([true]);
			await p.type(row.querySelector(`[aria-label="${label}"]`), typed);
			await p.click(
				row.querySelector(`[data-testid="member-setting-${field}-save"]`),
			);
			await p.written(1);
			expect(p.writes).toStrictEqual([
				{
					route: "update",
					id: ID,
					member: MEMBER(2),
					body: {
						revision: 9,
						set: {
							[field]: field === "copyIn" ? sent : { posix: sent },
						},
					},
				},
			]);
		},
	);

	it("each repository's setting has its own link target", async () => {
		const p = await several();
		for (const name of ["api", "web"])
			await p.click(
				p
					.rowOf(name)
					.querySelector('[data-testid="project-repository-commands"]'),
			);
		const ids = Array.from(
			p.container.querySelectorAll('[data-testid="member-setting-setup"]'),
			(row) => (row.id ? row : row.querySelector("[id]"))?.id,
		);
		expect(ids).toEqual([
			`member-setting-setup-${MEMBER(2)}`,
			`member-setting-setup-${MEMBER(3)}`,
		]);
	});

	it("Commands shows that repository's own values, and Reset sends reset for that field only", async () => {
		const p = await several();
		const row = p.rowOf("api");
		await p.click(
			row.querySelector('[data-testid="project-repository-commands"]'),
		);
		expect(
			row.querySelector<HTMLInputElement>(
				'[aria-label="Setup command on macOS and Linux"]',
			)?.value,
		).toBe("make api");
		await p.click(
			row.querySelector('[data-testid="member-setting-teardown-reset"]'),
		);
		await p.written(1);
		expect(p.writes).toStrictEqual([
			{
				route: "update",
				id: ID,
				member: MEMBER(2),
				body: { revision: 9, reset: ["teardown"] },
			},
		]);
	});

	it("offers no Ignore, Restore or Locate to a device that cannot edit", async () => {
		const p = await several(undefined, false);
		expect(p.buttons("project-repository-ignore")).toEqual([]);
		expect(p.buttons("project-repository-locate")).toEqual([]);
		const row = p.rowOf("api");
		await p.click(
			row.querySelector('[data-testid="project-repository-commands"]'),
		);
		expect(
			Array.from(
				row.querySelectorAll<HTMLInputElement>(
					'[data-testid="member-settings"] input, [data-testid="member-settings"] textarea',
				),
				(c) => c.disabled,
			),
		).toEqual([true, true, true, true, true]);
		expect(
			row.querySelectorAll(
				'[data-testid^="member-setting-"][data-testid$="-reset"]',
			),
		).toHaveLength(0);
	});

	it("Ignore keeps the row where it is and closes its commands", async () => {
		const p = await several();
		const before = rows(p.container).map((r) => r.label);
		const row = p.rowOf("api");
		await p.click(
			row.querySelector('[data-testid="project-repository-commands"]'),
		);
		expect(row.querySelector('[data-testid="member-settings"]')).not.toBeNull();
		p.ignore("/work/shop/api");
		await p.click(
			row.querySelector('[data-testid="project-repository-ignore"]'),
		);
		await p.written(1);
		expect(
			p.rowOf("api").querySelector('[data-testid="project-repository-ignored"]')
				?.textContent,
		).toBe("Ignored");
		expect(rows(p.container).map((r) => r.label)).toEqual(before);
		expect(
			p.rowOf("api").querySelector('[data-testid="member-settings"]'),
		).toBeNull();
	});

	it("shows no Commands and no Ignore on a project holding only itself", async () => {
		const p = await several([member(1, "/work/shop", { relative: "" })]);
		expect(p.buttons("project-repository-commands")).toEqual([]);
		expect(p.buttons("project-repository-ignore")).toEqual([]);
	});
});

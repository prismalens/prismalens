// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectPage } from "./ProjectPage";

const h = vi.hoisted(() => ({ hash: "", navigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		"data-testid": testId,
	}: {
		children?: ReactNode;
		"data-testid"?: string;
	}) => (
		<a href="/" data-testid={testId}>
			{children}
		</a>
	),
	useNavigate: () => h.navigate,
	useLocation: ({ select }: { select: (l: { hash: string }) => unknown }) =>
		select({ hash: h.hash }),
}));
vi.mock("@/components/shell/LayoutToggles", () => ({
	LayoutToggles: () => null,
}));
vi.mock("./ProjectSettings", () => ({
	ProjectSettingsSection: () => null,
	MemberSettingsRows: () => null,
	opensSeveral: () => false,
}));
vi.mock("./RemoveProject", () => ({
	RemoveProject: ({
		open,
		onRemoved,
	}: {
		open: boolean;
		onRemoved: () => void;
	}) =>
		open ? (
			<button type="button" data-testid="remove-dialog" onClick={onRemoved} />
		) : null,
}));

const ID = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
	h.hash = "";
	h.navigate.mockClear();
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

async function page({
	owner = true,
	sourceKind = "folder" as "folder" | "url",
	missing = false,
	refusal = null as string | null,
	hold = null as Promise<void> | null,
	terminal = true,
} = {}) {
	const values = {
		location: null,
		setup: {},
		teardown: {},
		copyIn: [],
		submodules: "skip",
		branchPrefix: "",
		workIn: "worktree",
	};
	const server = {
		missing,
		refusal,
		name: "shop",
		located: [] as unknown[],
		renamed: [] as unknown[],
		opened: [] as string[],
	};
	const view = () => ({
		id: ID,
		revision: 2,
		override: {},
		app: values,
		effective: values,
		defaultLocation: "/default/worktrees",
		missing: server.missing,
		members: [],
		grouped: false,
		lastRoots: null,
		partial: false,
		canEdit: owner,
	});
	const app = await renderWithApp(<ProjectPage id={ID} />, {
		api: {
			"repositories.get": () => ({
				id: ID,
				fullName: server.name,
				url: "C:/work/shop",
				subPath: null,
				iconUrl: null,
				sourceKind,
				plain: false,
				missing: server.missing,
				services: [],
				syncError: null,
				syncBranch: "main",
				syncHead: null,
			}),
			"repositories.list": { data: [], total: 0 },
			"sources.gitAccess": {
				state: "local",
				host: null,
				account: null,
				via: null,
				fix: null,
			},
			"sources.hostImages": { enabled: false },
			"threads.byProject": { projects: [] },
			"projectSettings.get": view,
			"repositories.scripts": { scripts: [] },
			"projectSettings.scan": view,
			"projectSettings.locate": ({ body }: ApiRequest) => {
				server.located.push(body);
				if (server.refusal) throw new Error(server.refusal);
				server.missing = false;
				return view();
			},
			"projectSettings.rename": async ({ params, body }: ApiRequest) => {
				server.renamed.push({ id: params.id, body });
				await hold;
				if (server.refusal) throw new Error(server.refusal);
				server.name = (body as { name: string }).name;
				return { name: server.name };
			},
			"projectSettings.openFolder": ({ params }: ApiRequest) => {
				server.opened.push(params.id);
				return { opened: true };
			},
			"terminal.availability": terminal
				? { available: true }
				: { available: false, reason: "not-host" },
			"settings.editors.list": { editors: [], default: null },
			"settings.threadContext.get": {},
			"operator.whoami": {
				via: "local",
				scopes: owner ? ["admin:access"] : [],
				reason: null,
			},
			"repositories.pickFolderAvailable": { available: false },
			"repositories.browseFolders": ({ body }: ApiRequest) => ({
				ok: true,
				path: (body as { path?: string }).path ?? "C:/",
				parent: null,
				git: false,
				entries: [],
				truncated: false,
			}),
		},
	});
	await idle(app.queryClient);
	const byId = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const click = async (el: string | Element | null | undefined) => {
		const node = typeof el === "string" ? byId(el) : el;
		if (!node) throw new Error(`nothing to click: ${String(el)}`);
		await act(async () => (node as HTMLElement).click());
	};
	const field = () => byId("project-name-field") as HTMLInputElement | null;
	const type = async (value: string, into = field()) => {
		if (!into) throw new Error("no field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(into, value);
			into.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const key = (name: string) =>
		act(async () => {
			field()?.dispatchEvent(
				new KeyboardEvent("keydown", { key: name, bubbles: true }),
			);
		});
	const settled = async () => {
		await until(() => expect(app.queryClient.isMutating()).toBe(0));
		await idle(app.queryClient);
	};
	/** Picks a folder through Find folder's own dialog, by typing it. */
	const locate = async (path: string) => {
		await click("project-locate");
		await until(() =>
			expect(byId("add-project-source")?.tagName).toBe("INPUT"),
		);
		await type(path, byId("add-project-source") as HTMLInputElement);
		await click("add-project-submit");
	};
	const name = () => byId("project-name")?.textContent;
	return {
		...app,
		server,
		byId,
		click,
		field,
		type,
		key,
		settled,
		locate,
		name,
	};
}

describe("renaming a project from its head", () => {
	it("turns the pressed name into a field that holds it", async () => {
		const p = await page();
		expect(p.field()).toBeNull();
		await p.click("project-rename");
		expect(p.field()?.value).toBe("shop");
	});

	it.each(["Enter", "blur"])(
		"sends the trimmed name to the project on %s",
		async (how) => {
			const p = await page();
			await p.click("project-rename");
			await p.type("  store  ");
			if (how === "Enter") await p.key("Enter");
			else await act(async () => p.field()?.blur());
			await p.settled();
			expect(p.server.renamed).toStrictEqual([
				{ id: ID, body: { name: "store" } },
			]);
			await until(() => expect(p.field()).toBeNull());
			expect(p.name()).toBe("store");
		},
	);

	it.each([
		["a blank name", "   "],
		["the same name", "shop "],
	])("sends nothing for %s and shows the name again", async (_, typed) => {
		const p = await page();
		await p.click("project-rename");
		await p.type(typed);
		await p.key("Enter");
		expect(p.field()).toBeNull();
		expect(p.name()).toBe("shop");
		expect(p.server.renamed).toStrictEqual([]);
	});

	it("leaves the name on Escape and sends nothing", async () => {
		const p = await page();
		await p.click("project-rename");
		await p.type("store");
		await p.key("Escape");
		expect(p.field()).toBeNull();
		expect(p.name()).toBe("shop");
		expect(p.server.renamed).toStrictEqual([]);
	});

	it("keeps the typed name in its field with the message when refused", async () => {
		const p = await page({ refusal: "Another project has that name." });
		await p.click("project-rename");
		await p.type("store");
		await p.key("Enter");
		await until(() =>
			expect(p.container.querySelector('[role="alert"]')?.textContent).toBe(
				"Another project has that name.",
			),
		);
		expect(p.field()?.value).toBe("store");
	});

	it("keeps a name typed while the rename before it was saving", async () => {
		let release = () => {};
		const p = await page({ hold: new Promise<void>((r) => (release = r)) });
		await p.click("project-rename");
		await p.type("store");
		await p.key("Enter");
		await until(() => expect(p.server.renamed).toHaveLength(1));
		await p.type("warehouse");
		release();
		await p.settled();
		expect(p.field()?.value).toBe("warehouse");
	});
});

describe("a project page whose folder is gone", () => {
	it('says "Not found" on its folder, and offers no New thread and no Open', async () => {
		const p = await page({ missing: true });
		expect(p.byId("project-folder-word")?.textContent).toBe("Not found");
		expect(p.byId("project-go-new")).toBeNull();
		expect(p.byId("details-open-folder")).toBeNull();
		expect(p.byId("project-go-threads")).not.toBeNull();
	});

	it("posts the picked folder on Find folder and brings New thread back", async () => {
		const p = await page({ missing: true });
		await p.locate("C:/moved/shop");
		await until(() => expect(p.byId("project-locate")).toBeNull());
		expect(p.server.located).toStrictEqual([{ path: "C:/moved/shop" }]);
		await until(() =>
			expect(p.byId("project-go-new")?.textContent).toBe("New thread"),
		);
	});

	it("keeps the picked folder and the message in the dialog when refused, and Use tries again", async () => {
		const p = await page({
			missing: true,
			refusal: "That folder holds another repository.",
		});
		await p.locate("C:/other");
		await until(() =>
			expect(p.byId("add-project-error")?.textContent).toBe(
				"That folder holds another repository.",
			),
		);
		expect((p.byId("add-project-source") as HTMLInputElement).value).toBe(
			"C:/other",
		);
		p.server.refusal = null;
		await p.click("add-project-submit");
		await until(() => expect(p.byId("project-locate")).toBeNull());
		expect(p.server.located).toStrictEqual([
			{ path: "C:/other" },
			{ path: "C:/other" },
		]);
	});

	it("gives a non-owner no Find folder, but still Remove project", async () => {
		const p = await page({ missing: true, owner: false });
		expect(p.byId("project-folder-word")?.textContent).toBe("Not found");
		expect(p.byId("project-locate")).toBeNull();
		expect(p.byId("project-remove")?.textContent).toBe("Remove project");
	});
});

describe("removing a project from its page", () => {
	it('keeps "Remove project" out of the head and opens the confirm', async () => {
		const p = await page();
		const button = p.byId("project-remove");
		expect(button?.textContent).toBe("Remove project");
		expect(p.byId("page-header")?.contains(button)).toBe(false);
		expect(p.byId("remove-dialog")).toBeNull();
		await p.click("project-remove");
		expect(
			document.body.querySelectorAll('[data-testid="remove-dialog"]'),
		).toHaveLength(1);
	});

	it("leaves for the first page once removed", async () => {
		const p = await page();
		await p.click("project-remove");
		await p.click("remove-dialog");
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
	});
});

describe("the sign at a project's head", () => {
	it("is shut when the page opens plainly", async () => {
		const p = await page();
		expect(p.byId("sign-panel")).toBeNull();
		await p.click("project-sign");
		await until(() => expect(p.byId("sign-panel")).not.toBeNull());
	});

	it("opens its panel at once when the address says #sign", async () => {
		h.hash = "sign";
		const p = await page();
		await until(() => expect(p.byId("sign-panel")).not.toBeNull());
	});
});

describe("Open folder at a project's head", () => {
	it("asks the host to open the project's folder", async () => {
		const p = await page();
		expect(p.byId("details-open-folder")?.textContent).toBe("Open");
		await p.click("details-open-folder");
		await p.settled();
		expect(p.server.opened).toEqual([ID]);
	});

	it.each([
		["a device that is not the host", { owner: false }],
		["a git URL project", { sourceKind: "url" as const }],
		["a folder that is gone", { missing: true }],
	])("is not offered for %s", async (_, over) => {
		const p = await page(over);
		expect(p.name()).toBe("shop");
		expect(
			p.byId("page-header")?.querySelector('[data-part="open"]'),
		).toBeNull();
	});
});

describe("Terminal under Open with", () => {
	let release = () => {};
	beforeEach(() => {
		release = terminalStore.registerHost();
	});
	// The page is still drawn here, and it reads the store.
	afterEach(() =>
		act(async () => {
			release();
			for (const tab of terminalStore.get().tabs)
				terminalStore.closeTab(tab.id);
		}),
	);

	/** The head's Open with rows; none when there is no second button to press. */
	const rows = async (p: Awaited<ReturnType<typeof page>>) => {
		const head = () =>
			p.byId("page-header")?.querySelector('[data-testid="details-open-with"]');
		if (!head()) return [];
		// A menu's trigger opens on the press, not on the click after it.
		await act(async () => {
			head()?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
		});
		const items = () => [
			...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
		];
		await until(() => expect(items().length).toBeGreaterThan(0));
		return items();
	};
	const terminalRow = async (p: Awaited<ReturnType<typeof page>>) =>
		(await rows(p)).find((i) => i.textContent === "Terminal");

	it("asks the terminal for this project when pressed", async () => {
		const asked = vi.fn();
		const off = terminalStore.onOpenRequest(asked);
		const p = await page();
		await p.click((await terminalRow(p)) ?? null);
		off();
		expect(terminalStore.get().tabs.map((t) => t.place)).toEqual([
			{ project: ID },
		]);
		expect(asked).toHaveBeenCalledTimes(1);
	});

	it("is not offered when no terminal panel is hosted", async () => {
		release();
		const p = await page();
		expect(p.byId("details-open-folder")).not.toBeNull();
		expect(await terminalRow(p)).toBeUndefined();
	});

	it("is not offered for a terminal this device may not open", async () => {
		const p = await page({ terminal: false });
		expect(p.byId("details-open-folder")).not.toBeNull();
		expect(await terminalRow(p)).toBeUndefined();
	});
});

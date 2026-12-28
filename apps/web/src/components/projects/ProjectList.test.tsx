// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectActivity, ProjectPlace } from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ProjectList } from "./ProjectList";

const h = vi.hoisted(() => ({
	navigate: vi.fn(),
	toast: vi.fn(),
	flow: null as { from?: string; initialPath?: string } | null,
	/** A refresh that failed over a list already held. */
	stale: false,
}));

vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => {
	const real =
		await importOriginal<
			typeof import("@/lib/api/hooks/use-repositories-orpc")
		>();
	return {
		...real,
		useAllRepositories: (params?: { enabled?: boolean }) => {
			const read = real.useAllRepositories(params);
			return h.stale
				? {
						...read,
						failure: {
							error: new Error("down"),
							partial: false,
							retry: () => {},
						},
					}
				: read;
		},
	};
});
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	Link: ({
		children,
		to,
		params,
		search,
		...props
	}: {
		children?: ReactNode;
		to: string;
		params?: { id: string };
		search?: { project?: string };
	}) => (
		<a
			href={`${to.replace("$id", params?.id ?? "")}${search?.project ? `?project=${search.project}` : ""}`}
			{...props}
		>
			{children}
		</a>
	),
}));
vi.mock("./AddProjectFlow", () => ({
	AddProjectFlow: (p: {
		from?: string;
		initialPath?: string;
		onOpenChange: (open: boolean) => void;
		onAdded: (id: string) => void;
		onImported: (done: { added: number }) => void;
	}) => {
		h.flow = { from: p.from, initialPath: p.initialPath };
		return (
			<div data-testid="add-project-flow">
				<button
					type="button"
					data-testid="flow-close"
					onClick={() => p.onOpenChange(false)}
				/>
				<button
					type="button"
					data-testid="flow-added"
					onClick={() => p.onAdded("p9")}
				/>
				<button
					type="button"
					data-testid="flow-imported"
					onClick={() => p.onImported({ added: 2 })}
				/>
			</div>
		);
	},
}));

beforeEach(() => {
	h.navigate.mockClear();
	h.toast.mockReset().mockReturnValue({ dismiss: () => {} });
	sendFeedbackTo(h.toast);
	h.flow = null;
	h.stale = false;
});
afterEach(() => {
	vi.restoreAllMocks();
});

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

interface Row {
	id: string;
	fullName: string;
	url: string;
	subPath: string | null;
	iconUrl: null;
	syncBranch: null;
	sourceKind: "folder" | "url";
	plain: boolean;
	missing: boolean;
	createdAt: string;
	place?: ProjectPlace;
	repositories?: number;
}

const row = (n: number, over: Partial<Row> = {}): Row => ({
	id: `p${n}`,
	fullName: `shop${n}`,
	url: `C:/work/shop${n}`,
	subPath: null,
	iconUrl: null,
	syncBranch: null,
	sourceKind: "folder",
	plain: false,
	missing: false,
	createdAt: ago(100 * HOUR),
	...over,
});

const activityOf = (
	id: string,
	over: Partial<ProjectActivity> = {},
): ProjectActivity => ({
	repositoryId: id,
	lastUsedAt: ago(50 * HOUR),
	waits: 0,
	works: 0,
	pulls: [],
	pullCount: 0,
	...over,
});

const pull = (number: number, tone: "open" | "failing", title: string) => ({
	url: `https://github.com/acme/shop/pull/${number}`,
	number,
	title,
	tone,
});

async function list(
	start: {
		rows?: Row[];
		activity?: ProjectActivity[];
		add?: boolean;
		owner?: boolean;
		terminal?: boolean;
		fail?: boolean;
	} = {},
) {
	const server = {
		rows: start.rows ?? [row(1)],
		activity: start.activity ?? [],
		fail: start.fail ?? false,
	};
	const opened: unknown[] = [];
	const app = await renderWithApp(<ProjectList add={start.add} />, {
		api: {
			"repositories.list": ({ query }: ApiRequest) => {
				if (server.fail) throw new Error("down");
				const offset = Number(query.offset ?? 0);
				return {
					data: server.rows.slice(offset, offset + 100),
					total: server.rows.length,
				};
			},
			"threads.byProject": () => ({ projects: server.activity }),
			"operator.whoami": {
				via: "local",
				scopes: start.owner === false ? [] : ["admin:access"],
				reason: null,
			},
			"sources.hostImages": { enabled: true },
			"terminal.availability": start.terminal
				? { available: true, reason: null }
				: { available: false, reason: "not-host" },
			"projectImport.importAvailable": { available: true },
			"projectSettings.openFolder": ({ params }: ApiRequest) => {
				opened.push(params.id);
				return { opened: true };
			},
			"repositories.pickFolderAvailable": { available: false },
			"settings.editors.list": { editors: [], default: null },
			"settings.threadContext.get": {},
		},
	});
	await idle(app.queryClient);
	const all = (id: string) => [
		...app.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	const byId = (id: string) => all(id)[0] ?? null;
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
	};
	const names = () => all("project-row-open").map((e) => e.textContent);
	const reread = async () => {
		await act(async () => {
			await app.queryClient.invalidateQueries();
		});
		await idle(app.queryClient);
	};
	const type = async (value: string) => {
		const el = byId("projects-filter") as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(el, value);
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	return { ...app, server, opened, all, byId, click, names, reread, type };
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

const rowsOf = (p: Awaited<ReturnType<typeof list>>) =>
	p.all("project-row") as HTMLElement[];

describe("ProjectList with no projects", () => {
	it("shows every way to add on the page and no Add button in the bar", async () => {
		const p = await list({ rows: [] });
		expect(p.byId("projects-none")?.querySelector("h2")?.textContent).toBe(
			"Add your first project",
		);
		expect(
			[...p.container.querySelectorAll('[data-testid^="add-first-"]')].map(
				(b) => b.textContent,
			),
		).toEqual([
			"This computer",
			"GitHub",
			"GitLab",
			"Bitbucket",
			"Git URL",
			"Your agents",
		]);
		expect(p.byId("add-project")).toBeNull();
	});

	it.each([
		["add-first-folder", "source folder"],
		["add-first-url", "source url"],
		["add-first-github", "github.com"],
		["add-first-agents", "source agents"],
	])("opens Add at the way %s stands for", async (id, from) => {
		const p = await list({ rows: [] });
		await p.click(p.byId(id));
		expect(h.flow?.from).toBe(from);
	});
});

describe("ProjectList with no projects, after Add closes", () => {
	it("hands focus to the first way to add, as there is no Add button", async () => {
		const p = await list({ rows: [] });
		await p.click(p.byId("add-first-github"));
		await act(async () => {
			p.byId("flow-close")?.click();
			await new Promise((r) => requestAnimationFrame(() => r(null)));
		});
		await waitForUi(() =>
			expect(document.activeElement).toBe(p.byId("add-first-folder")),
		);
	});
});

describe("ProjectList as a Settings page", () => {
	const flowOpen = (p: Awaited<ReturnType<typeof list>>) =>
		p.byId("add-project-flow") !== null;
	const replaced = {
		to: "/settings",
		search: { tab: "projects" },
		replace: true,
	};
	const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
	const closeBy = async (p: Awaited<ReturnType<typeof list>>, id: string) => {
		await act(async () => {
			(p.byId(id) as HTMLButtonElement).click();
			await frame();
		});
	};

	it("keeps Add project shut until asked, and a close then goes nowhere", async () => {
		const p = await list();
		expect(flowOpen(p)).toBe(false);
		await p.click(p.byId("add-project"));
		expect(flowOpen(p)).toBe(true);
		await closeBy(p, "flow-close");
		expect(flowOpen(p)).toBe(false);
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it("opens Add project at once for add, and a close replaces the URL with Settings → Projects", async () => {
		const p = await list({ add: true });
		expect(flowOpen(p)).toBe(true);
		await closeBy(p, "flow-close");
		expect(flowOpen(p)).toBe(false);
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith(replaced);
	});

	it("replaces the URL too when an import closes it, and counts the added projects", async () => {
		const p = await list({ add: true });
		await closeBy(p, "flow-imported");
		expect(flowOpen(p)).toBe(false);
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith(replaced);
		expect(h.toast.mock.calls.map(([t]) => t.title)).toEqual([
			"Added 2 projects",
		]);
	});

	it("opens the project's own page once it is added", async () => {
		const p = await list({ add: true });
		await p.click(p.byId("flow-added"));
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith({
			to: "/projects/$id",
			params: { id: "p9" },
		});
	});

	it.each([
		["Cancel or Escape", "flow-close"],
		["an import", "flow-imported"],
	])("hands focus back to the Add project button after %s", async (_, id) => {
		const p = await list();
		await p.click(p.byId("add-project"));
		await closeBy(p, id);
		expect(document.activeElement).toBe(p.byId("add-project"));
	});

	it("opens Add with a git link dropped on the page, and ignores a link that is none", async () => {
		const p = await list();
		const drop = async (url: string) => {
			const event = new Event("drop", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "dataTransfer", {
				value: {
					types: ["text/uri-list"],
					getData: (t: string) => (t === "text/uri-list" ? url : ""),
				},
			});
			await act(async () => {
				p.byId("projects-page")?.dispatchEvent(event);
			});
		};
		await drop("not a link");
		expect(flowOpen(p)).toBe(false);
		await drop("https://github.com/acme/shop.git");
		expect(flowOpen(p)).toBe(true);
		expect(h.flow?.initialPath).toBe("https://github.com/acme/shop.git");
	});
});

describe("ProjectList rows", () => {
	it("links the name to its page and New thread to /new with the project", async () => {
		const p = await list();
		expect(p.byId("project-row-open")?.getAttribute("href")).toBe(
			"/projects/p1",
		);
		expect(p.byId("project-row-new")?.getAttribute("href")).toBe(
			"/new?project=p1",
		);
	});

	it.each([
		[
			"the path, for a folder whose name says nothing else",
			row(1, { fullName: "shop", url: "C:/work/a/shop", subPath: "api" }),
			"C:\\work\\a\\shop\\api",
		],
		[
			"owner and repository, when the name does not already say it",
			row(1, {
				fullName: "shop",
				place: {
					state: "here",
					branch: "main",
					remote: {
						host: "github.com",
						name: "acme/storefront",
						url: "https://github.com/acme/storefront",
					},
				},
			}),
			"acme/storefront",
		],
		[
			"the number of repositories",
			row(1, { fullName: "shop", repositories: 4 }),
			"4 repositoriesC:\\work\\shop1",
		],
	])("says %s on its source line", async (_, over, says) => {
		const p = await list({ rows: [over] });
		const line = p.byId("project-row-source")?.cloneNode(true) as HTMLElement;
		line.querySelector(".sr-only")?.remove();
		expect(line.textContent).toBe(says);
	});

	it("names two projects with one name by owner and name, and tells them apart by path", async () => {
		const p = await list({
			rows: [
				row(1, { fullName: "acme/shop", url: "C:/a/shop" }),
				row(2, { fullName: "beta/shop", url: "C:/b/shop" }),
			],
		});
		expect(p.names().sort()).toEqual(["acme/shop", "beta/shop"]);
		expect(
			p
				.all("project-row-source")
				.map((e) => {
					const line = e.cloneNode(true) as HTMLElement;
					line.querySelector(".sr-only")?.remove();
					return line.textContent;
				})
				.sort(),
		).toEqual(["C:\\a\\shop", "C:\\b\\shop"]);
	});

	it.each([
		["gone", "Not found"],
		["away", "Drive not connected"],
	] as const)(
		"says %s as %s, offers Find folder and no New thread",
		async (state, word) => {
			const p = await list({
				rows: [
					row(1, {
						missing: true,
						place: { state, branch: null },
					}),
					row(2),
				],
			});
			const lost = rowsOf(p).find((r) => r.textContent?.includes("shop1"));
			expect(
				lost?.querySelector('[data-testid="project-row-missing"]')?.textContent,
			).toBe(word);
			expect(
				lost?.querySelector('[data-testid="project-locate"]')?.textContent,
			).toBe("Find folder");
			expect(lost?.querySelector('[data-testid="project-row-new"]')).toBeNull();
			const here = rowsOf(p).find((r) => r.textContent?.includes("shop2"));
			expect(
				here?.querySelector('[data-testid="project-row-missing"]'),
			).toBeNull();
			expect(here?.querySelector('[data-testid="project-locate"]')).toBeNull();
			expect(
				here?.querySelector('[data-testid="project-row-new"]'),
			).not.toBeNull();
		},
	);

	it("offers no Find folder to a device that is not the host", async () => {
		const p = await list({
			owner: false,
			rows: [row(1, { missing: true })],
		});
		expect(p.byId("project-row-missing")?.textContent).toBe("Not found");
		expect(p.byId("project-locate")).toBeNull();
	});

	it("says when it was last used", async () => {
		const p = await list({
			rows: [row(1)],
			activity: [activityOf("p1", { lastUsedAt: ago(3 * HOUR + 60_000) })],
		});
		expect(p.byId("project-row-used")?.textContent).toBe("3h");
	});

	it.each([
		[1, "1 thread waits for you", "Question"],
		[2, "2 threads wait for you", "Question2"],
	])("holds %i waiting in its slot, as %s", async (waits, label, text) => {
		const p = await list({ activity: [activityOf("p1", { waits })] });
		const slot = p.byId("project-waits");
		expect([slot?.getAttribute("aria-label"), slot?.textContent]).toEqual([
			label,
			text,
		]);
		expect(p.byId("project-works")).toBeNull();
	});

	it.each([
		[1, "1 thread works", "Working"],
		[3, "3 threads work", "Working3"],
	])("holds %i working in its slot, as %s", async (works, label, text) => {
		const p = await list({ activity: [activityOf("p1", { works })] });
		const slot = p.byId("project-works");
		expect([slot?.getAttribute("aria-label"), slot?.textContent]).toEqual([
			label,
			text,
		]);
		expect(p.byId("project-waits")).toBeNull();
	});

	it("draws no count and no pull request for a project with nothing going on", async () => {
		const p = await list();
		expect(p.names()).toEqual(["shop1"]);
		expect(
			[
				p.byId("project-waits"),
				p.byId("project-works"),
				p.byId("project-pulls"),
			].map((e) => e === null),
		).toEqual([true, true, true]);
	});

	it("goes to its threads when its waiting count is pressed", async () => {
		const p = await list({ activity: [activityOf("p1", { waits: 2 })] });
		await p.click(p.byId("project-waits"));
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith({
			to: "/new",
			search: { project: "p1" },
		});
	});

	it("opens its one pull request on press", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const p = await list({
			activity: [
				activityOf("p1", { pulls: [pull(7, "failing", "Fix")], pullCount: 1 }),
			],
		});
		const slot = p.byId("project-pulls");
		expect(slot?.getAttribute("aria-label")).toBe(
			"Pull request: checks failing",
		);
		await p.click(slot);
		expect(open).toHaveBeenCalledExactlyOnceWith(
			"https://github.com/acme/shop/pull/7",
			"_blank",
			"noreferrer",
		);
	});

	it("lists several pull requests, and a pick opens that one", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const p = await list({
			activity: [
				activityOf("p1", {
					pulls: [pull(7, "failing", "Fix"), pull(8, "open", "Add")],
					pullCount: 2,
				}),
			],
		});
		const slot = p.byId("project-pulls");
		expect(slot?.getAttribute("aria-label")).toBe(
			"2 open pull requests, the first: checks failing",
		);
		expect(slot?.textContent).toBe("2");
		await p.click(slot);
		const options = () => [
			...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
		];
		await waitForUi(() =>
			expect(options().map((o) => o.textContent)).toEqual(["#7 Fix", "#8 Add"]),
		);
		await p.click(options()[1]);
		expect(open).toHaveBeenCalledExactlyOnceWith(
			"https://github.com/acme/shop/pull/8",
			"_blank",
			"noreferrer",
		);
	});

	const menu = async (p: Awaited<ReturnType<typeof list>>) => {
		await act(async () => {
			p.byId("project-row")?.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
			);
		});
		const items = () => [
			...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		];
		await waitForUi(() => expect(items().length).toBeGreaterThan(1));
		return items;
	};

	it("offers New thread, Threads, Open folder, Open in, Copy path, the sign and Remove on right-click", async () => {
		const p = await list();
		const items = await menu(p);
		expect(items().map((i) => i.textContent)).toEqual([
			"New thread",
			"Threads",
			"Open folder",
			"Open in",
			"Copy path",
			"Change its sign…",
			"Remove…",
		]);
	});

	it("leaves New thread and Open folder out of the menu of a lost project", async () => {
		const p = await list({ rows: [row(1, { missing: true })] });
		const items = await menu(p);
		expect(items().map((i) => i.textContent)).toEqual([
			"Threads",
			"Copy path",
			"Change its sign…",
			"Remove…",
		]);
	});

	it("goes to the project's page with its sign asked for", async () => {
		const p = await list();
		const items = await menu(p);
		await p.click(items().find((i) => i.textContent === "Change its sign…"));
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith({
			to: "/projects/$id",
			params: { id: "p1" },
			hash: "sign",
		});
	});
});

describe("ProjectList order", () => {
	const used = (id: string, hours: number) =>
		activityOf(id, { lastUsedAt: ago(hours * HOUR) });

	it("puts the last used first and holds that order while the page is open", async () => {
		const p = await list({
			rows: [row(1), row(2), row(3)],
			activity: [used("p1", 30), used("p2", 1), used("p3", 10)],
		});
		expect(p.names()).toEqual(["shop2", "shop3", "shop1"]);
		p.server.activity = [used("p1", 0), used("p2", 40), used("p3", 20)];
		await p.reread();
		expect(p.names()).toEqual(["shop2", "shop3", "shop1"]);
	});

	it("puts a project added while the page is open first", async () => {
		const p = await list({
			rows: [row(1), row(2)],
			activity: [used("p1", 2), used("p2", 1)],
		});
		p.server.rows = [row(1), row(2), row(3, { createdAt: ago(0) })];
		await p.reread();
		expect(p.names()).toEqual(["shop3", "shop2", "shop1"]);
	});
});

describe("ProjectList filter", () => {
	const nine = () => Array.from({ length: 9 }, (_, i) => row(i + 1));
	const ten = () => [
		...nine(),
		row(10, {
			fullName: "zeta",
			url: "D:/elsewhere/q",
			place: {
				state: "here",
				branch: "main",
				remote: {
					host: "github.com",
					name: "acme/hidden-remote",
					url: "https://github.com/acme/hidden-remote",
				},
			},
		}),
	];

	it("shows a filter only above nine projects", async () => {
		const small = await list({ rows: nine() });
		expect(small.byId("projects-filter")).toBeNull();
		await small.unmount();
		const big = await list({ rows: ten() });
		expect(big.byId("projects-filter")).not.toBeNull();
	});

	it.each([
		["name", "ZETA"],
		["path", "elsewhere"],
		["remote name", "hidden-remote"],
	])("matches a project by its %s", async (_, typed) => {
		const p = await list({ rows: ten() });
		await p.type(typed);
		expect(p.names()).toEqual(["zeta"]);
	});

	it('says "No project matches" when nothing does', async () => {
		const p = await list({ rows: ten() });
		await p.type("nothing like this");
		expect(p.names()).toEqual([]);
		expect(p.container.textContent).toContain("No project matches");
	});
});

describe("ProjectList when the list fails", () => {
	it("says so with Retry, shows no empty page, and keeps the Add project bar", async () => {
		const p = await list({ fail: true });
		const problem = () => p.byId("state-problem");
		expect(problem()?.textContent).toBe("Projects did not load.Retry");
		expect(p.byId("projects-none")).toBeNull();
		expect(p.byId("add-project")).not.toBeNull();
		p.server.fail = false;
		await p.click(problem()?.querySelector("button"));
		await waitForUi(() => expect(p.names()).toEqual(["shop1"]));
		expect(problem()).toBeNull();
	});

	it("keeps the bar over an empty list whose refresh failed", async () => {
		h.stale = true;
		const p = await list({ rows: [] });
		expect(p.byId("state-problem")?.textContent).toBe(
			"Projects did not load.Retry",
		);
		expect(p.byId("projects-none")).toBeNull();
		expect(p.byId("add-project")).not.toBeNull();
	});
});

describe("Open terminal here on a project's row", () => {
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

	it("is in the row's menu and opens a terminal in the project's folder", async () => {
		const p = await list({ terminal: true });
		const items = () => [
			...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		];
		await act(async () => {
			p.byId("project-row-open")?.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, button: 2 }),
			);
		});
		const row = () =>
			items().find((i) => i.textContent === "Open terminal here");
		await waitForUi(() => expect(row()).toBeDefined());

		await p.click(row());

		expect(terminalStore.get().tabs.map((t) => t.place)).toEqual([
			{ project: "p1" },
		]);
		expect(p.opened).toEqual([]);
	});
});

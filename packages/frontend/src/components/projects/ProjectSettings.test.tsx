// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectKind,
	ProjectOverride,
	ProjectSettings,
	ProjectValues,
} from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectSettingsSection } from "./ProjectSettings";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
}));

const ID = "00000000-0000-4000-8000-000000000001";

const APP: ProjectValues = {
	location: null,
	setup: { posix: "pnpm install" },
	teardown: {},
	copyIn: [],
	submodules: "skip",
	branchPrefix: "app",
	workIn: "worktree",
};

interface Server {
	app: ProjectValues;
	override: ProjectOverride;
	revision: number;
	canEdit: boolean;
	/** PATCH bodies, in order. */
	patches: unknown[];
	/** Answer the next PATCH 409 with this message. */
	conflict: string | null;
	/** Holds every PATCH answer until it settles. */
	hold: Promise<void> | null;
}

const fresh = (over: Partial<Server> = {}): Server => ({
	app: APP,
	override: {},
	revision: 3,
	canEdit: true,
	patches: [],
	conflict: null,
	hold: null,
	...over,
});

const view = (s: Server): ProjectSettings => ({
	id: ID,
	revision: s.revision,
	override: s.override,
	app: s.app,
	effective: { ...s.app, ...s.override },
	defaultLocation: "/default/worktrees",
	missing: false,
	members: [],
	grouped: false,
	lastRoots: null,
	partial: false,
	canEdit: s.canEdit,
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

async function open(over: Partial<Server> = {}, kind: ProjectKind = "repo") {
	const server = fresh(over);
	const app = await renderWithApp(
		<ProjectSettingsSection id={ID} kind={kind} />,
		{
			api: {
				"projectSettings.get": () => view(server),
				"projectSettings.update": async ({ body }: ApiRequest) => {
					server.patches.push(body);
					await server.hold;
					const b = body as {
						set?: ProjectOverride;
						reset?: (keyof ProjectValues)[];
					};
					const next = { ...server.override, ...b.set };
					for (const k of b.reset ?? []) delete next[k];
					server.override = next;
					server.revision++;
					return view(server);
				},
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
		},
	);
	// The fake answers 200 or 500, so a 409 is answered in front of it.
	const fake = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const req = input instanceof Request ? input : null;
		const method = init?.method ?? req?.method;
		if (method !== "PATCH" || server.conflict === null)
			return fake(input, init);
		const message = server.conflict;
		server.conflict = null;
		server.patches.push(
			JSON.parse(req ? await req.text() : String(init?.body)),
		);
		return new Response(
			JSON.stringify({
				defined: false,
				code: "CONFLICT",
				status: 409,
				message,
			}),
			{ status: 409, headers: { "Content-Type": "application/json" } },
		);
	}) as typeof fetch;
	const q = <T extends Element = HTMLElement>(sel: string) =>
		app.container.querySelector<T>(sel);
	const byId = (id: string) => q(`[data-testid="${id}"]`);
	const row = (key: string) => byId(`project-setting-${key}`);
	const origin = (key: string) =>
		row(key)?.querySelector('[data-testid="setting-origin"]')?.textContent;
	const input = (label: string) =>
		q<HTMLInputElement>(`[aria-label="${label}"]`) as HTMLInputElement;
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
	};
	const button = (key: string, name: string) =>
		Array.from(row(key)?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent === name,
		);
	const type = async (label: string, value: string) => {
		const el = input(label);
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		await act(async () => {
			Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const pick = async (label: string, option: string) => {
		const mouse = { bubbles: true, button: 0, pointerType: "mouse" };
		await act(async () => {
			q(`[aria-label="${label}"]`)?.dispatchEvent(
				new PointerEvent("pointerdown", mouse),
			);
		});
		const found = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="option"]'),
		).find((o) => o.textContent === option);
		if (!found) throw new Error(`no option ${option}`);
		await act(async () => {
			found.dispatchEvent(new PointerEvent("pointerup", mouse));
			found.click();
		});
	};
	const settled = async () => {
		await until(() => expect(app.queryClient.isMutating()).toBe(0));
		await idle(app.queryClient);
	};
	const reread = async () => {
		await act(async () => {
			await app.queryClient.invalidateQueries();
		});
		await settled();
	};
	await until(() =>
		expect(byId("project-worktrees")?.querySelector("h3")?.textContent).toBe(
			"Worktrees",
		),
	);
	await settled();
	return {
		...app,
		server,
		byId,
		row,
		origin,
		input,
		click,
		button,
		type,
		pick,
		settled,
		reread,
	};
}

const KEYS = [
	"workIn",
	"location",
	"branchPrefix",
	"setup",
	"teardown",
	"copyIn",
	"submodules",
];

describe("where a project's value comes from", () => {
	it('says "From app" and offers no Reset on a value with no override', async () => {
		const p = await open();
		expect(p.origin("branchPrefix")).toBe("From app");
		expect(p.byId("project-setting-branchPrefix-reset")).toBeNull();
	});

	it("names the app's value and offers Reset on an overridden one", async () => {
		const p = await open({ override: { branchPrefix: "feat" } });
		expect(p.origin("branchPrefix")).toBe("Project override. App: app");
		expect(p.byId("project-setting-branchPrefix-reset")?.textContent).toBe(
			"Reset",
		);
	});

	it("counts an empty setup as an override and still names the app's command", async () => {
		const p = await open({ override: { setup: {} } });
		expect(p.origin("setup")).toBe(
			"Project override. App: macOS and Linux: pnpm install",
		);
		expect(p.byId("project-setting-setup-reset")?.textContent).toBe("Reset");
		expect(p.input("Setup command on macOS and Linux").value).toBe("");
	});
});

describe("changing a project's settings", () => {
	it("sends Reset as the current revision and that key only", async () => {
		const p = await open({
			revision: 7,
			override: { setup: {}, branchPrefix: "feat" },
		});
		await p.click(p.byId("project-setting-setup-reset"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([{ revision: 7, reset: ["setup"] }]);
		expect(p.origin("setup")).toBe("From app");
		expect(p.origin("branchPrefix")).toBe("Project override. App: app");
	});

	it("sends a typed branch prefix only on Save, with that key only", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		await p.settled();
		expect(p.server.patches).toStrictEqual([]);
		await p.click(p.byId("project-setting-branchPrefix-save"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "feat" } },
		]);
		expect(p.input("Branch prefix").value).toBe("feat");
		expect(p.byId("project-setting-branchPrefix-save")).toBeNull();
	});

	it("restores the saved value on Discard and sends nothing", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		await p.click(p.button("branchPrefix", "Discard"));
		await p.settled();
		expect(p.input("Branch prefix").value).toBe("app");
		expect(p.button("branchPrefix", "Save")).toBeUndefined();
		expect(p.server.patches).toStrictEqual([]);
	});

	it('saves "New threads work in" as picked, with that key only', async () => {
		const p = await open();
		await p.pick("New threads work in", "My checkout");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { workIn: "checkout" } },
		]);
	});

	it("saves Submodules as picked, with that key only", async () => {
		const p = await open();
		await p.pick("Submodules", "Recursive");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { submodules: "recursive" } },
		]);
	});

	it("keeps the typed text on a 409, shows the message, re-reads, and saves with the new revision", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		p.server.conflict = "These settings changed. Check them and save again.";
		p.server.revision = 9;
		const gets = () =>
			p.calls.filter((c) => c === "projectSettings.get").length;
		const before = gets();
		await p.click(p.byId("project-setting-branchPrefix-save"));
		await until(() => expect(gets()).toBe(before + 1));
		await p.settled();
		expect(p.input("Branch prefix").value).toBe("feat");
		expect(
			p.row("branchPrefix")?.querySelector('[role="alert"]')?.textContent,
		).toBe("These settings changed. Check them and save again.");
		await p.click(p.byId("project-setting-branchPrefix-save"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "feat" } },
			{ revision: 9, set: { branchPrefix: "feat" } },
		]);
	});

	it("saves a draft on the revision it was typed against, though a re-read brought a newer one", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		p.server.revision = 5;
		p.server.app = { ...APP, setup: { posix: "npm ci" } };
		await p.reread();
		await p.click(p.byId("project-setting-branchPrefix-save"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "feat" } },
		]);
	});

	it.each([
		["Submodules", "submodules", "Recursive", { submodules: "recursive" }],
		["New threads work in", "workIn", "My checkout", { workIn: "checkout" }],
	] as const)(
		"keeps a %s pick refused as stale, and Save sends it on the new revision",
		async (label, key, option, set) => {
			const p = await open();
			p.server.conflict = "These settings changed. Check them and save again.";
			p.server.revision = 9;
			await p.pick(label, option);
			await p.settled();
			const shown = p.row(key)?.querySelector('[role="combobox"]')?.textContent;
			await p.click(p.byId(`project-setting-${key}-save`));
			await p.settled();
			expect([shown, p.server.patches]).toStrictEqual([
				option,
				[
					{ revision: 3, set },
					{ revision: 9, set },
				],
			]);
		},
	);

	it("offers no Browse for a location while one is saving", async () => {
		let release = () => {};
		const p = await open({ hold: new Promise<void>((r) => (release = r)) });
		await p.type("Location", "/a");
		await p.click(p.byId("project-setting-location-save"));
		await until(() => expect(p.server.patches).toHaveLength(1));
		const whileSaving = (p.byId("project-location-browse") as HTMLButtonElement)
			.disabled;
		release();
		await p.settled();
		expect([
			whileSaving,
			(p.byId("project-location-browse") as HTMLButtonElement).disabled,
		]).toEqual([true, false]);
	});

	it("shows a changed app value on an inherited row, keeps an override's value and keeps a draft", async () => {
		const p = await open({ override: { setup: { posix: "make" } } });
		await p.type("Teardown command on macOS and Linux", "make clean");
		p.server.app = {
			...APP,
			branchPrefix: "next",
			setup: { posix: "npm ci" },
			teardown: { posix: "docker compose down" },
		};
		await p.reread();
		expect(p.input("Branch prefix").value).toBe("next");
		expect(p.input("Setup command on macOS and Linux").value).toBe("make");
		expect(p.origin("setup")).toBe(
			"Project override. App: macOS and Linux: npm ci",
		);
		expect(p.input("Teardown command on macOS and Linux").value).toBe(
			"make clean",
		);
		expect(p.server.patches).toStrictEqual([]);
	});
});

describe("which settings a project has", () => {
	it('splits a repository\'s rows into "New threads" and "Worktrees"', async () => {
		const p = await open();
		const group = (id: string) => [
			p.byId(id)?.querySelector("h3")?.textContent,
			KEYS.filter((k) =>
				p.byId(id)?.querySelector(`[data-testid="project-setting-${k}"]`),
			),
		];
		expect(group("project-new-threads")).toEqual(["New threads", ["workIn"]]);
		expect(group("project-worktrees")).toEqual(["Worktrees", KEYS.slice(1)]);
	});

	it('shows a repository every row, including "Files to copy in" and "New threads work in"', async () => {
		const p = await open();
		expect(KEYS.filter((k) => p.row(k))).toEqual(KEYS);
	});

	it('hides "Files to copy in" and "New threads work in" for a git URL', async () => {
		const p = await open({}, "remote");
		expect(KEYS.filter((k) => p.row(k))).toEqual([
			"location",
			"branchPrefix",
			"setup",
			"teardown",
			"submodules",
		]);
	});

	it("shows a plain folder with repositories in it its worktree settings", async () => {
		const app = await renderWithApp(
			<ProjectSettingsSection id={ID} kind="folder" />,
			{
				api: {
					"projectSettings.get": {
						...view(fresh()),
						members: [
							{
								id: "00000000-0000-4000-8000-000000000002",
								path: "/work/shop/api",
								relative: "api",
								added: false,
								ignored: false,
								missing: false,
								destination: "api",
								override: {},
							},
						],
					},
				},
			},
		);
		await until(() =>
			expect(
				app.container.querySelector('[data-testid="project-worktrees"] h3')
					?.textContent,
			).toBe("Worktrees"),
		);
		expect(
			KEYS.filter((k) =>
				app.container.querySelector(`[data-testid="project-setting-${k}"]`),
			),
		).toEqual(KEYS);
		expect(app.container.textContent).not.toContain(
			"Threads work in this folder itself",
		);
	});

	it('shows a plain folder no setting rows, only why, under "New threads"', async () => {
		const app = await renderWithApp(
			<ProjectSettingsSection id={ID} kind="folder" />,
			{ api: { "projectSettings.get": view(fresh()) } },
		);
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		expect(app.container.querySelector("h3")?.textContent).toBe("New threads");
		expect(app.container.querySelector("p")?.textContent).toBe(
			"Threads work in this folder itself, so it has no worktree settings.",
		);
		expect(
			app.container.querySelectorAll(
				'[data-testid^="project-setting-"], input, textarea, button',
			),
		).toHaveLength(0);
	});

	it("disables every control, offers no Reset, Save or Browse and says why to a non-owner", async () => {
		const p = await open({
			canEdit: false,
			override: { branchPrefix: "feat", workIn: "checkout" },
		});
		expect(p.byId("project-worktrees")?.querySelector("p")?.textContent).toBe(
			"Only the owner can change these: setup and teardown run commands on the host.",
		);
		const controls = Array.from(
			p.container.querySelectorAll<HTMLInputElement>(
				'input:not([aria-hidden="true"]), textarea, [role="combobox"]',
			),
		);
		expect(
			controls.map((c) => [c.getAttribute("aria-label"), c.disabled]),
		).toEqual([
			["New threads work in", true],
			["Location", true],
			["Branch prefix", true],
			["Setup command on macOS and Linux", true],
			["Setup command on Windows", true],
			["Teardown command on macOS and Linux", true],
			["Teardown command on Windows", true],
			["Files to copy in", true],
			["Submodules", true],
		]);
		expect(
			Array.from(p.container.querySelectorAll("button"))
				.map((b) => b.textContent)
				.filter((t) => /Reset|Save|Browse/.test(t ?? "")),
		).toEqual([]);
		expect(p.byId("project-location-browse")).toBeNull();
	});
});

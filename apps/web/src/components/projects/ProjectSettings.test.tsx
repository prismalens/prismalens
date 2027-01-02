// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectKind,
	ProjectMember,
	ProjectOverride,
	ProjectSettings,
	ProjectValues,
	Repository,
} from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectSettingsSection } from "./ProjectSettings";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
}));
vi.mock("@/components/settings/SourceDisplaySettings", () => ({
	PrDefaults: () => null,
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
	unreadable?: ProjectSettings["unreadable"];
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
	unreadable: s.unreadable,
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

const projectOf = (kind: ProjectKind) =>
	({
		id: ID,
		sourceKind: kind === "remote" ? "url" : "folder",
		plain: kind === "folder",
	}) as Repository;

async function open(over: Partial<Server> = {}, kind: ProjectKind = "repo") {
	const server = fresh(over);
	const app = await renderWithApp(
		<ProjectSettingsSection project={projectOf(kind)} />,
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
					server.unreadable = server.unreadable?.filter(
						(k) => !b.reset?.includes(k),
					);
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
				"operator.whoami": {
					via: "local",
					scopes: ["admin:access"],
					reason: null,
				},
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
	const setValue = (el: Element, value: string) => {
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	};
	const type = async (label: string, value: string) => {
		const el = input(label);
		await act(async () => {
			el.focus();
			setValue(el, value);
		});
	};
	const enter = async (label: string) => {
		await act(async () => {
			input(label).dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
	};
	const focus = async (label: string) => {
		await act(async () => input(label).focus());
	};
	const leave = async (label: string) => {
		await act(async () => input(label).blur());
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
	await until(() => expect(byId("project-settings")).not.toBeNull());
	await settled();
	return {
		...app,
		server,
		byId,
		row,
		input,
		click,
		button,
		type,
		enter,
		focus,
		leave,
		pick,
		settled,
		reread,
	};
}

const KEYS = ["workIn", "branchPrefix", "location", "copyIn", "submodules"];

describe("which values are the project's own", () => {
	it("offers no Reset on a value with no override", async () => {
		const p = await open();
		expect(p.input("Branch prefix").value).toBe("app");
		expect(p.byId("project-setting-branchPrefix-reset")).toBeNull();
	});

	it("offers Reset on an overridden one, and shows the project's value", async () => {
		const p = await open({ override: { branchPrefix: "feat" } });
		expect(p.input("Branch prefix").value).toBe("feat");
		expect(p.byId("project-setting-branchPrefix-reset")?.textContent).toBe(
			"Reset",
		);
	});

	it("counts an empty list of copied files as an override", async () => {
		const p = await open({
			app: { ...APP, copyIn: [".env"] },
			override: { copyIn: [] },
		});
		expect(p.byId("project-setting-copyIn-reset")?.textContent).toBe("Reset");
		expect(
			p.row("copyIn")?.querySelectorAll('[data-testid="copy-in"]'),
		).toHaveLength(0);
	});
});

describe("changing a project's settings", () => {
	it("sends Reset as the current revision and that key only", async () => {
		const p = await open({
			revision: 7,
			override: { submodules: "recursive", branchPrefix: "feat" },
		});
		await p.click(p.byId("project-setting-submodules-reset"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 7, reset: ["submodules"] },
		]);
		expect(
			p.row("submodules")?.querySelector('[role="combobox"]')?.textContent,
		).toBe("Skip");
		expect(p.byId("project-setting-submodules-reset")).toBeNull();
		expect(p.byId("project-setting-branchPrefix-reset")).not.toBeNull();
	});

	it("shows no Save or Discard while a prefix is typed, and sends nothing before it is left", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		await p.settled();
		expect(p.server.patches).toStrictEqual([]);
		expect(p.button("branchPrefix", "Save")).toBeUndefined();
		expect(p.button("branchPrefix", "Discard")).toBeUndefined();
	});

	it.each(["left", "entered"] as const)(
		"saves a typed branch prefix once it is %s, with that key only",
		async (how) => {
			const p = await open();
			await p.type("Branch prefix", "feat");
			if (how === "left") await p.leave("Branch prefix");
			else await p.enter("Branch prefix");
			await p.settled();
			expect(p.server.patches).toStrictEqual([
				{ revision: 3, set: { branchPrefix: "feat" } },
			]);
			expect(p.input("Branch prefix").value).toBe("feat");
		},
	);

	it("turns a space in a branch prefix into a dash", async () => {
		const p = await open();
		await p.type("Branch prefix", "my fix");
		await p.enter("Branch prefix");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "my-fix" } },
		]);
	});

	it("sends nothing when what was typed is what is saved", async () => {
		const p = await open();
		await p.type("Branch prefix", "appx");
		await p.type("Branch prefix", "app");
		await p.leave("Branch prefix");
		await p.settled();
		expect(p.server.patches).toStrictEqual([]);
	});

	it("resets the override when the value typed is the app's own", async () => {
		const p = await open({ override: { branchPrefix: "feat" } });
		await p.type("Branch prefix", "app");
		await p.enter("Branch prefix");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, reset: ["branchPrefix"] },
		]);
	});

	it("says which saved values can't be read, and Reset clears one", async () => {
		const p = await open({ unreadable: ["branchPrefix", "workIn"] });
		const rows = () =>
			[...document.querySelectorAll('[data-testid="setting-unreadable"]')].map(
				(n) =>
					n
						.closest('[data-testid^="project-setting-"]')
						?.getAttribute("data-testid"),
			);
		expect(rows()).toEqual([
			"project-setting-workIn",
			"project-setting-branchPrefix",
		]);
		await act(async () =>
			document
				.querySelector<HTMLButtonElement>(
					'[data-testid="project-setting-branchPrefix-reset"]',
				)
				?.click(),
		);
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, reset: ["branchPrefix"] },
		]);
		expect(rows()).toEqual(["project-setting-workIn"]);
	});

	it('saves "Work in" as picked, with that key only', async () => {
		const p = await open();
		await p.pick("Work in", "My checkout");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { workIn: "checkout" } },
		]);
	});

	it("saves Submodules as picked, with that key only", async () => {
		const p = await open();
		await p.pick("Submodules", "All");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { submodules: "recursive" } },
		]);
	});

	it("keeps the typed text on a 409, shows the message, re-reads, and Save sends the new revision", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		p.server.conflict = "These settings changed. Check them and save again.";
		p.server.revision = 9;
		const gets = () =>
			p.calls.filter((c) => c === "projectSettings.get").length;
		const before = gets();
		await p.enter("Branch prefix");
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
		expect(p.button("branchPrefix", "Save")).toBeUndefined();
	});

	it("restores the saved value on Discard after a refusal, and sends nothing more", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		p.server.conflict = "These settings changed.";
		await p.enter("Branch prefix");
		await p.settled();
		await p.click(p.button("branchPrefix", "Discard"));
		await p.settled();
		expect(p.input("Branch prefix").value).toBe("app");
		expect(p.button("branchPrefix", "Save")).toBeUndefined();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "feat" } },
		]);
	});

	it("saves a draft on the revision it was typed against, though a re-read brought a newer one", async () => {
		const p = await open();
		await p.type("Branch prefix", "feat");
		p.server.revision = 5;
		p.server.app = { ...APP, setup: { posix: "npm ci" } };
		await p.reread();
		await p.enter("Branch prefix");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { branchPrefix: "feat" } },
		]);
	});

	it("keeps a Submodules pick refused as stale, and Save sends it on the new revision", async () => {
		const p = await open();
		p.server.conflict = "These settings changed. Check them and save again.";
		p.server.revision = 9;
		await p.pick("Submodules", "All");
		await p.settled();
		const shown = p
			.row("submodules")
			?.querySelector('[role="combobox"]')?.textContent;
		await p.click(p.byId("project-setting-submodules-save"));
		await p.settled();
		expect([shown, p.server.patches]).toStrictEqual([
			"All",
			[
				{ revision: 3, set: { submodules: "recursive" } },
				{ revision: 9, set: { submodules: "recursive" } },
			],
		]);
	});

	it("says why a Work in pick was refused, shows the saved value, and picking again sends the new revision", async () => {
		const p = await open();
		p.server.conflict = "These settings changed. Check them and save again.";
		p.server.revision = 9;
		await p.pick("Work in", "My checkout");
		await p.settled();
		expect(p.row("workIn")?.querySelector('[role="alert"]')?.textContent).toBe(
			"These settings changed. Check them and save again.",
		);
		expect(
			p.row("workIn")?.querySelector('[role="combobox"]')?.textContent,
		).toBe("New worktree");
		await p.pick("Work in", "My checkout");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { workIn: "checkout" } },
			{ revision: 9, set: { workIn: "checkout" } },
		]);
	});

	it("saves a folder picked for new worktrees, and offers no other while it saves", async () => {
		let release = () => {};
		const p = await open({ hold: new Promise<void>((r) => (release = r)) });
		const browse = () => p.byId("project-location-browse") as HTMLButtonElement;
		await p.click(browse());
		const at = (id: string) =>
			document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		await until(() => expect(at("add-project-source")?.tagName).toBe("INPUT"));
		await act(async () => {
			const el = at("add-project-source") as HTMLInputElement;
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(el, "/a");
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await p.click(at("add-project-submit"));
		await until(() => expect(p.server.patches).toHaveLength(1));
		const whileSaving = browse().disabled;
		release();
		await p.settled();
		expect([whileSaving, browse().disabled]).toEqual([true, false]);
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { location: "/a" } },
		]);
	});

	it("shows a changed app value on an inherited row, keeps an override's value and keeps a draft", async () => {
		const p = await open({ override: { submodules: "top-level" } });
		await p.type("Branch prefix", "mine");
		p.server.app = {
			...APP,
			branchPrefix: "next",
			submodules: "recursive",
			workIn: "checkout",
		};
		await p.reread();
		const picked = (key: string) =>
			p.row(key)?.querySelector('[role="combobox"]')?.textContent;
		expect(picked("workIn")).toBe("My checkout");
		expect(picked("submodules")).toBe("Top level");
		expect(p.input("Branch prefix").value).toBe("mine");
		expect(p.server.patches).toStrictEqual([]);
	});
});

describe("the files copied into a new worktree", () => {
	const chips = (p: Awaited<ReturnType<typeof open>>) =>
		Array.from(
			p.row("copyIn")?.querySelectorAll('[data-testid="copy-in"]') ?? [],
			(c) => c.textContent,
		);

	it("shows a chip for each, and adds the typed one on Enter", async () => {
		const p = await open({ override: { copyIn: [".env"] } });
		expect(chips(p)).toEqual([".env"]);
		await p.type("Add a file to copy", " .env.local ");
		await p.enter("Add a file to copy");
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { copyIn: [".env", ".env.local"] } },
		]);
		expect(chips(p)).toEqual([".env", ".env.local"]);
		expect(p.input("Add a file to copy").value).toBe("");
	});

	it("does not add a file twice", async () => {
		const p = await open({ override: { copyIn: [".env"] } });
		await p.type("Add a file to copy", ".env");
		await p.enter("Add a file to copy");
		await p.settled();
		expect(p.server.patches).toStrictEqual([]);
		expect(chips(p)).toEqual([".env"]);
	});

	it("takes one out by its own button", async () => {
		const p = await open({ override: { copyIn: [".env", ".npmrc"] } });
		await p.click(p.input("Don't copy .env"));
		await p.settled();
		expect(p.server.patches).toStrictEqual([
			{ revision: 3, set: { copyIn: [".npmrc"] } },
		]);
		expect(chips(p)).toEqual([".npmrc"]);
	});
});

describe("which settings a project has", () => {
	const shown = (p: Awaited<ReturnType<typeof open>>) =>
		KEYS.filter((k) => p.row(k));

	it('shows a repository every row, in one panel called "New threads"', async () => {
		const p = await open();
		expect(p.byId("project-settings")?.querySelector("h3")?.textContent).toBe(
			"New threads",
		);
		expect(p.byId("project-settings")?.id).toBe("project-settings");
		expect(
			Array.from(
				p.container.querySelectorAll('[data-testid^="project-setting-"]'),
				(e) => e.getAttribute("data-testid"),
			).filter((id) => KEYS.some((k) => id === `project-setting-${k}`)),
		).toEqual(KEYS.map((k) => `project-setting-${k}`));
		// Setup and Teardown are among the project's scripts, not here.
		expect(p.row("setup")).toBeNull();
		expect(p.row("teardown")).toBeNull();
	});

	it('hides "Files copied in" and "Work in" for a git URL', async () => {
		const p = await open({}, "remote");
		expect(shown(p)).toEqual(["branchPrefix", "location", "submodules"]);
	});

	const api: ProjectMember = {
		id: "00000000-0000-4000-8000-000000000002",
		path: "/work/shop/api",
		relative: "api",
		added: false,
		ignored: false,
		missing: false,
		destination: "api",
		override: {},
	};

	it("shows a plain folder with repositories in it every row", async () => {
		const app = await renderWithApp(
			<ProjectSettingsSection project={projectOf("folder")} />,
			{
				api: {
					"projectSettings.get": { ...view(fresh()), members: [api] },
				},
			},
		);
		await until(() =>
			expect(
				app.container.querySelector('[data-testid="project-settings"]'),
			).not.toBeNull(),
		);
		expect(
			KEYS.filter((k) =>
				app.container.querySelector(`[data-testid="project-setting-${k}"]`),
			),
		).toEqual(KEYS);
	});

	it("shows a plain folder without repositories nothing", async () => {
		const app = await renderWithApp(
			<ProjectSettingsSection project={projectOf("folder")} />,
			{ api: { "projectSettings.get": view(fresh()) } },
		);
		await until(() => expect(app.queryClient.isFetching()).toBe(0));
		await idle(app.queryClient);
		expect(app.calls).toContain("projectSettings.get");
		expect(app.container.innerHTML).toBe("");
	});

	it("disables every control, offers no Reset, Save or Browse and says why to a non-owner", async () => {
		const p = await open({
			canEdit: false,
			override: { branchPrefix: "feat", workIn: "checkout", copyIn: [".env"] },
		});
		expect(p.byId("project-settings")?.querySelector("p")?.textContent).toBe(
			"Only the owner can change these.",
		);
		const controls = Array.from(
			p.container.querySelectorAll<HTMLInputElement>(
				'input:not([aria-hidden="true"]), textarea, [role="combobox"]',
			),
		);
		expect(
			controls.map((c) => [c.getAttribute("aria-label"), c.disabled]),
		).toEqual([
			["Work in", true],
			["Branch prefix", true],
			["Add a file to copy", true],
			["Submodules", true],
		]);
		expect(p.input("Don't copy .env").disabled).toBe(true);
		expect(
			Array.from(p.container.querySelectorAll("button"))
				.map((b) => b.textContent)
				.filter((t) => /Reset|Save|Browse/.test(t ?? "")),
		).toEqual([]);
		expect(p.byId("project-location-browse")).toBeNull();
	});
});

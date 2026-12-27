// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { AddProjectDialog } from "./AddProjectDialog";

const h = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	Link: ({ children }: { children?: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));

const REPO_URL = "https://github.com/acme/shop.git";

beforeEach(() => {
	h.navigate.mockClear();
});

interface Folder {
	git?: boolean;
	root?: string;
	error?: "missing" | "denied";
}

/** The dialog on a computer whose folders are `disk`, with GitHub signed in. */
async function dialog({
	disk = {} as Record<string, Folder>,
	projects = [] as object[],
	folderOnly = false,
} = {}) {
	const onChoose = vi.fn();
	const onOpenChange = vi.fn();
	const app = await renderWithApp(
		<AddProjectDialog
			open
			folderOnly={folderOnly}
			onOpenChange={onOpenChange}
			onChoose={onChoose}
		/>,
		{
			api: {
				"operator.whoami": {
					via: "local",
					scopes: ["admin:access"],
					reason: null,
				},
				"repositories.pickFolderAvailable": { available: false },
				"repositories.browseFolders": ({ body }: ApiRequest) => {
					const path = (body as { path?: string | null }).path ?? "/home";
					const at = disk[path];
					if (at?.error) return { ok: false, path, error: at.error };
					return {
						ok: true,
						path,
						parent: "/",
						git: !!at?.git,
						...(at?.root ? { root: at.root } : {}),
						entries: [],
						truncated: false,
					};
				},
				"repositories.list": { data: projects, total: projects.length },
				"projectImport.importAvailable": { available: false },
				"sources.gitHosts": [
					{
						host: "github.com",
						access: { state: "ready", account: "me", via: "gh" },
						order: ["stored"],
						stored: [],
						env: null,
						machine: null,
						ambiguous: false,
						unpinnedRepos: [],
					},
				],
				"sources.hostRepositories": {
					credential: "resolved",
					repositories: [
						{
							fullName: "acme/shop",
							url: REPO_URL,
							private: false,
							pushedAt: null,
							ownerAvatarUrl: null,
						},
					],
					hasMore: false,
				},
				"sources.hostImages": { enabled: false },
			},
		},
	);
	const byId = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const press = async (id: string) =>
		act(async () => {
			const el = byId(id);
			if (!el) throw new Error(`no ${id}`);
			el.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, button: 0 }),
			);
			el.click();
		});
	const type = async (id: string, value: string) =>
		act(async () => {
			const input = byId(id) as HTMLInputElement;
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	const found = () => byId("add-project-found")?.getAttribute("data-found");
	const submit = () => byId("add-project-submit") as HTMLButtonElement;
	const tile = (id: string) =>
		byId(`add-project-row-${id}`)?.getAttribute("aria-selected");
	await waitForUi(() =>
		expect(
			byId(folderOnly ? "add-project-entries" : "add-project-row-github"),
		).not.toBeNull(),
	);
	return {
		...app,
		onChoose,
		onOpenChange,
		byId,
		press,
		type,
		found,
		submit,
		tile,
	};
}

describe("what Add project says before Add is pressed", () => {
	it.each([
		["a git folder never pushed", { git: true }, "local", false],
		["a folder without git", {}, "plain", false],
		["a folder inside a repository", { root: "/work" }, "inside", false],
		["a folder that is missing", { error: "missing" }, "missing", true],
		["a folder that may not be read", { error: "denied" }, "denied", true],
	] as const)(
		"shows %s, and Add stays off only when it cannot take it",
		async (_, at, is, off) => {
			const p = await dialog({ disk: { "/work/shop": at } });
			expect(p.found()).toBe("nothing");
			await p.type("add-project-source", "/work/shop");
			await waitForUi(() => expect(p.found()).toBe(is));
			expect(p.submit().disabled).toBe(off);
			expect(p.onChoose).not.toHaveBeenCalled();
		},
	);

	it('says "Already a project" for one, keeps Add off and offers to open it', async () => {
		const p = await dialog({
			disk: { "/work/shop": { git: true } },
			projects: [
				{ id: "p1", sourceKind: "folder", url: "/work/shop", subPath: null },
			],
		});
		await p.type("add-project-source", "/work/shop");
		await waitForUi(() =>
			expect(p.byId("add-project-found")?.textContent).toContain(
				"Already a project",
			),
		);
		expect(p.submit().disabled).toBe(true);
		await act(async () => p.byId("add-project-open")?.click());
		expect(p.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(h.navigate).toHaveBeenCalledExactlyOnceWith({
			to: "/projects/$id",
			params: { id: "p1" },
		});
	});

	it("selects a pressed repository without adding it; Add then adds its URL", async () => {
		const p = await dialog();
		await p.press("add-project-row-github");
		await waitForUi(() => expect(p.byId("host-repo")).not.toBeNull());
		expect(p.submit().disabled).toBe(true);
		await p.press("host-repo");
		expect(p.byId("host-repo")?.getAttribute("aria-pressed")).toBe("true");
		expect(p.found()).toBe("repo");
		expect(p.onChoose).not.toHaveBeenCalled();
		await p.press("add-project-submit");
		expect(p.onChoose).toHaveBeenCalledExactlyOnceWith(REPO_URL);
	});

	it("moves to the Git URL tile when a git URL is typed as a path", async () => {
		const p = await dialog();
		await p.type("add-project-source", REPO_URL);
		expect(p.tile("url")).toBe("true");
		expect((p.byId("add-project-url") as HTMLInputElement).value).toBe(
			REPO_URL,
		);
		expect(p.found()).toBe("repo");
	});

	it("takes a git link dropped on the dialog to the Git URL tile", async () => {
		const p = await dialog();
		const event = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", {
			value: { types: ["text/uri-list"], getData: () => REPO_URL },
		});
		await act(async () => {
			p.byId("add-project-dialog")?.dispatchEvent(event);
		});
		expect(p.tile("url")).toBe("true");
		expect((p.byId("add-project-url") as HTMLInputElement).value).toBe(
			REPO_URL,
		);
	});

	it("shows only the folder list where a folder alone is asked for", async () => {
		const p = await dialog({ folderOnly: true });
		await p.type("add-project-source", "/work/shop");
		expect(p.byId("add-project-from")).toBeNull();
		expect(p.byId("add-project-found")).toBeNull();
		expect(p.byId("add-project-entries")).not.toBeNull();
		expect(p.submit().disabled).toBe(false);
	});
});

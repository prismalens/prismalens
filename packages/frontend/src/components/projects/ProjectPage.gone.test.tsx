// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectPage } from "./ProjectPage";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
	useLocation: () => "",
}));
vi.mock("@/components/thread/NewThread", () => ({
	NewThread: () => <div data-testid="message-box" />,
}));
vi.mock("@/components/settings/SourceDisplaySettings", () => ({
	PrDefaults: () => null,
}));
vi.mock("@/components/shell/LayoutToggles", () => ({
	LayoutToggles: () => null,
}));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));
vi.mock("./ProjectSettings", () => ({ ProjectSettingsSection: () => null }));
vi.mock("./ProjectRepositories", () => ({ ProjectRepositories: () => null }));
vi.mock("./RemoveProject", () => ({
	RemoveProject: ({ open }: { open: boolean }) =>
		open ? <div data-testid="remove-dialog" /> : null,
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadAskState: () => ({ statusFor: () => ({}) }),
	useThreads: () => ({ data: { data: [] }, isLoading: false, error: null }),
}));

const ID = "00000000-0000-4000-8000-000000000001";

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

async function page({ canEdit = true, refusal = null as string | null } = {}) {
	const values = {
		location: null,
		setup: {},
		teardown: {},
		copyIn: [],
		submodules: "skip",
		branchPrefix: "",
		workIn: "worktree",
	};
	const server = { missing: true, located: [] as unknown[], refusal };
	const view = () => ({
		id: ID,
		revision: 2,
		override: {},
		app: values,
		effective: values,
		defaultLocation: "/default/worktrees",
		missing: server.missing,
		members: [],
		partial: false,
		canEdit,
	});
	const app = await renderWithApp(<ProjectPage id={ID} />, {
		api: {
			"repositories.get": () => ({
				id: ID,
				fullName: "shop",
				url: "C:/work/shop",
				subPath: null,
				iconUrl: null,
				sourceKind: "folder",
				plain: false,
				missing: server.missing,
				services: [],
				syncError: null,
				syncBranch: "main",
				syncHead: null,
			}),
			"repositories.runBase": { branch: "main", head: null },
			"sources.gitAccess": {
				state: "local",
				host: null,
				account: null,
				via: null,
				fix: null,
			},
			"projectSettings.get": view,
			"projectSettings.locate": ({ body }: ApiRequest) => {
				server.located.push(body);
				if (server.refusal) throw new Error(server.refusal);
				server.missing = false;
				return view();
			},
			"operator.whoami": { via: "local", scopes: [], reason: null },
			"repositories.pickFolderAvailable": { available: false },
		},
	});
	const byId = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const click = async (id: string) => {
		const el = byId(id);
		if (!el) throw new Error(`no ${id}`);
		await act(async () => el.click());
	};
	await idle(app.queryClient);
	/** Picks a folder through Locate's own dialog, by typing it. */
	const locate = async (path: string) => {
		await click("project-locate");
		await until(() =>
			expect(byId("add-project-source")?.tagName).toBe("INPUT"),
		);
		const input = byId("add-project-source") as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, path);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await click("add-project-submit");
	};
	return { ...app, server, byId, click, locate };
}

describe("a project page whose folder is gone", () => {
	it('shows "Folder is gone" with the path in place of the message box', async () => {
		const p = await page();
		expect(p.byId("project-gone")?.querySelector("h2")?.textContent).toBe(
			"Folder is gone",
		);
		expect(p.byId("project-gone")?.querySelector("p")?.textContent).toBe(
			"Nothing is at C:/work/shop. If it moved, show where it is now: its threads and settings stay.",
		);
		expect(p.byId("message-box")).toBeNull();
	});

	it("posts the picked folder on Locate and brings the message box back", async () => {
		const p = await page();
		await p.locate("C:/moved/shop");
		await until(() => expect(p.byId("project-gone")).toBeNull());
		expect(p.server.located).toStrictEqual([{ path: "C:/moved/shop" }]);
		expect(
			p.container.querySelectorAll('[data-testid="message-box"]'),
		).toHaveLength(1);
	});

	it("keeps the picked folder and the message in Locate's dialog when it is refused, and Use tries again", async () => {
		const p = await page({ refusal: "That folder holds another repository." });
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
		await until(() => expect(p.byId("project-gone")).toBeNull());
		expect(p.server.located).toStrictEqual([
			{ path: "C:/other" },
			{ path: "C:/other" },
		]);
	});

	it("gives a non-owner no Locate, but still Remove project", async () => {
		const p = await page({ canEdit: false });
		expect(p.byId("project-locate")).toBeNull();
		expect(p.byId("project-gone")?.querySelector("p")?.textContent).toBe(
			"Nothing is at C:/work/shop. If it moved, show where it is now: its threads and settings stay. Only the owner can do that.",
		);
		expect(p.byId("project-gone-remove")?.textContent).toBe("Remove project");
		expect(p.byId("remove-dialog")).toBeNull();
		await p.click("project-gone-remove");
		expect(
			document.body.querySelectorAll('[data-testid="remove-dialog"]'),
		).toHaveLength(1);
	});
});

describe("removing a project from its page", () => {
	it('keeps "Remove project" in the last section, not the header, and opens the confirm', async () => {
		const p = await page();
		const button = p.byId("project-remove");
		expect(button?.textContent).toBe("Remove project");
		expect(p.container.querySelector("header")?.textContent).toBe("shop");
		const section = p.byId("project-remove-section");
		expect(section?.contains(button)).toBe(true);
		expect(section?.nextElementSibling).toBeNull();
		expect(p.byId("remove-dialog")).toBeNull();
		await p.click("project-remove");
		expect(
			document.body.querySelectorAll('[data-testid="remove-dialog"]'),
		).toHaveLength(1);
	});
});

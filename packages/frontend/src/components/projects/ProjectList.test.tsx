// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectList } from "./ProjectList";

const h = vi.hoisted(() => ({
	rows: [] as {
		id: string;
		fullName: string;
		url: string;
		subPath: string | null;
		iconUrl: null;
		syncBranch: null;
	}[],
	navigate: vi.fn(),
	toast: vi.fn(),
	failed: false,
	stale: false,
	partial: false,
	retry: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	Link: ({
		children,
		to,
		params,
		...props
	}: {
		children?: React.ReactNode;
		to: string;
		params?: { id: string };
	}) => (
		<a href={to.replace("$id", params?.id ?? "")} {...props}>
			{children}
		</a>
	),
}));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));
vi.mock("./AddProjectFlow", () => ({
	AddProjectFlow: ({
		onOpenChange,
		onAdded,
		onImported,
	}: {
		onOpenChange: (open: boolean) => void;
		onAdded: (id: string) => void;
		onImported: (done: { added: number }) => void;
	}) => (
		<div data-testid="add-project-flow">
			<button
				type="button"
				data-testid="flow-close"
				onClick={() => onOpenChange(false)}
			/>
			<button
				type="button"
				data-testid="flow-added"
				onClick={() => onAdded("p9")}
			/>
			<button
				type="button"
				data-testid="flow-imported"
				onClick={() => onImported({ added: 2 })}
			/>
		</div>
	),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => {
	const useRepositories = () => {
		const hasFailure = h.failed || h.stale || h.partial;
		return {
			data: h.failed ? undefined : { data: h.rows },
			isLoading: false,
			isPending: false,
			failure: hasFailure
				? { error: new Error("down"), partial: h.partial, retry: h.retry }
				: null,
			settled: true,
		};
	};
	return { useRepositories, useAllRepositories: useRepositories };
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.rows = [];
	h.navigate.mockClear();
	h.toast.mockClear();
	h.retry.mockClear();
	h.failed = false;
	h.stale = false;
	h.partial = false;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

const adds = () => host.querySelectorAll('[data-testid="add-project"]');

describe("ProjectList with no projects", () => {
	it("shows one Add project, in the page body, under a title that says what to do", () => {
		act(() => root.render(<ProjectList />));
		expect(
			host.querySelector('[data-testid="projects-none"] h2')?.textContent,
		).toBe("Add your first project");
		expect(
			host.querySelector('[data-testid="projects-none"] p')?.textContent,
		).toBe("Give each thread its code.");
		expect(adds()).toHaveLength(1);
		expect(host.querySelector('[data-testid="projects-services"]')).toBeNull();
		act(() => (adds()[0] as HTMLButtonElement).click());
		expect(
			host.querySelector('[data-testid="add-project-flow"]'),
		).not.toBeNull();
	});

	it("keeps Add project and the Services link at the top of the page once a project exists", () => {
		h.rows = [
			{
				id: "p1",
				fullName: "shop",
				url: "C:/work/shop",
				subPath: null,
				iconUrl: null,
				syncBranch: null,
			},
		];
		act(() => root.render(<ProjectList />));
		expect(host.querySelector('[data-testid="projects-none"]')).toBeNull();
		expect(adds()).toHaveLength(1);
		const top = adds()[0]?.parentElement;
		expect(
			top
				?.querySelector('[data-testid="projects-services"]')
				?.getAttribute("href"),
		).toBe("/services");
		expect(
			top?.querySelector('[data-testid="projects-services"]')?.textContent,
		).toBe("Manage services");
		expect(top?.closest('[data-testid="projects-page"]')).not.toBeNull();
	});
});

describe("ProjectList as a Settings page", () => {
	const shop = {
		id: "p1",
		fullName: "shop",
		url: "C:/work/shop",
		subPath: null,
		iconUrl: null,
		syncBranch: null,
	} as const;

	it("opens Add project at once for add, and a close goes back to Settings → Projects", () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList add />));
		expect(
			host.querySelector('[data-testid="add-project-flow"]'),
		).not.toBeNull();
		act(() =>
			(
				host.querySelector('[data-testid="flow-close"]') as HTMLButtonElement
			).click(),
		);
		expect(host.querySelector('[data-testid="add-project-flow"]')).toBeNull();
		expect(h.navigate).toHaveBeenCalledTimes(1);
		expect(h.navigate).toHaveBeenCalledWith({
			to: "/settings",
			search: { tab: "projects" },
			replace: true,
		});
	});

	it("keeps Add project shut until asked, and a close then goes nowhere", () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList />));
		expect(host.querySelector('[data-testid="add-project-flow"]')).toBeNull();
		act(() => (adds()[0] as HTMLButtonElement).click());
		expect(
			host.querySelector('[data-testid="add-project-flow"]'),
		).not.toBeNull();
		act(() =>
			(
				host.querySelector('[data-testid="flow-close"]') as HTMLButtonElement
			).click(),
		);
		expect(host.querySelector('[data-testid="add-project-flow"]')).toBeNull();
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it("opens the project's own page once it is added", () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList add />));
		act(() =>
			(
				host.querySelector('[data-testid="flow-added"]') as HTMLButtonElement
			).click(),
		);
		expect(h.navigate).toHaveBeenCalledWith({
			to: "/projects/$id",
			params: { id: "p9" },
		});
	});

	it("links each project row to its page, /projects/<id>", () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList />));
		expect(
			host.querySelector('[data-testid="project-row"]')?.getAttribute("href"),
		).toBe("/projects/p1");
	});
});

describe("ProjectList rows", () => {
	it("tells two projects with one name apart by where each lives", () => {
		h.rows = ["C:/work/a/shop", "C:/work/b/shop"].map((url, i) => ({
			id: `p${i}`,
			fullName: "shop",
			url,
			subPath: i === 1 ? "api" : null,
			iconUrl: null,
			syncBranch: null,
		}));
		act(() => root.render(<ProjectList />));
		expect(
			Array.from(
				host.querySelectorAll('[data-testid="project-row-url"]'),
				(e) => e.textContent,
			),
		).toEqual(["C:/work/a/shop", "C:/work/b/shop/api"]);
	});
});

describe("ProjectList when the list fails", () => {
	it("shows Projects did not load. with Retry, no projects-none blank, and keeps the Add project bar", () => {
		h.failed = true;
		act(() => root.render(<ProjectList />));
		const problem = host.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Projects did not load.Retry");
		expect(host.querySelector('[data-testid="projects-none"]')).toBeNull();
		act(() => problem?.querySelector<HTMLButtonElement>("button")?.click());
		expect(h.retry).toHaveBeenCalledTimes(1);
		expect(adds()).toHaveLength(1);
		expect(
			host
				.querySelector('[data-testid="projects-services"]')
				?.getAttribute("href"),
		).toBe("/services");
		act(() => (adds()[0] as HTMLButtonElement).click());
		expect(
			host.querySelector('[data-testid="add-project-flow"]'),
		).not.toBeNull();
	});

	it("shows loaded rows plus Couldn't load every project. on partial failure", () => {
		h.rows = [
			{
				id: "p1",
				fullName: "shop",
				url: "C:/work/shop",
				subPath: null,
				iconUrl: null,
				syncBranch: null,
			},
		];
		h.partial = true;
		act(() => root.render(<ProjectList />));
		expect(host.querySelectorAll('[data-testid="project-row"]')).toHaveLength(
			1,
		);
		expect(host.querySelector('[data-testid="projects-none"]')).toBeNull();
		const problem = host.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Couldn't load every project.Retry");
		act(() => problem?.querySelector<HTMLButtonElement>("button")?.click());
		expect(h.retry).toHaveBeenCalledTimes(1);
	});
});

describe("ProjectList when a refresh fails over an empty list", () => {
	it("shows the Add project bar with Projects did not load. and no projects-none blank, though the cached list is empty", () => {
		h.rows = [];
		h.stale = true;
		act(() => root.render(<ProjectList />));
		expect(
			host.querySelector('[data-testid="state-problem"]')?.textContent,
		).toBe("Projects did not load.Retry");
		expect(host.querySelector('[data-testid="projects-none"]')).toBeNull();
		expect(adds().length).toBe(1);
		expect(
			host.querySelector('[data-testid="projects-services"]'),
		).not.toBeNull();
	});

	it("still shows the empty page's one Add project when nothing failed", () => {
		h.rows = [];
		act(() => root.render(<ProjectList />));
		expect(host.querySelector('[data-testid="projects-none"]')).not.toBeNull();
		expect(adds()).toHaveLength(1);
		expect(host.querySelector('[data-testid="projects-services"]')).toBeNull();
	});
});

describe("closing Add project on the Settings page", () => {
	const shop = {
		id: "p1",
		fullName: "shop",
		url: "C:/work/shop",
		subPath: null,
		iconUrl: null,
		syncBranch: null,
	} as const;
	const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
	const closeBy = async (id: string) => {
		await act(async () => {
			(
				host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement
			).click();
			await frame();
		});
	};
	const replaced = {
		to: "/settings",
		search: { tab: "projects" },
		replace: true,
	};

	it("replaces the URL with /settings?tab=projects, dropping add, when it closes by Cancel or Escape", async () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList add />));
		await closeBy("flow-close");
		expect(h.navigate).toHaveBeenCalledTimes(1);
		expect(h.navigate).toHaveBeenCalledWith(replaced);
	});

	it("replaces the URL too when an import closes it, and counts the added projects", async () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList add />));
		await closeBy("flow-imported");
		expect(host.querySelector('[data-testid="add-project-flow"]')).toBeNull();
		expect(h.navigate).toHaveBeenCalledTimes(1);
		expect(h.navigate).toHaveBeenCalledWith(replaced);
		expect(h.toast).toHaveBeenCalledTimes(1);
		expect(h.toast).toHaveBeenCalledWith({ title: "Added 2 projects" });
	});

	it("leaves the URL alone when the dialog was opened by the button", async () => {
		h.rows = [shop];
		act(() => root.render(<ProjectList />));
		act(() => (adds()[0] as HTMLButtonElement).click());
		await closeBy("flow-close");
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it.each([
		["Cancel or Escape", "flow-close"],
		["an import", "flow-imported"],
	])("hands focus back to the Add project button after %s", async (_, id) => {
		h.rows = [shop];
		act(() => root.render(<ProjectList />));
		act(() => (adds()[0] as HTMLButtonElement).click());
		await closeBy(id);
		expect(document.activeElement).toBe(adds()[0]);
	});

	it("hands focus back to the page's one Add project when the list is empty", async () => {
		act(() => root.render(<ProjectList />));
		act(() => (adds()[0] as HTMLButtonElement).click());
		await closeBy("flow-close");
		expect(document.activeElement).toBe(adds()[0]);
	});
});

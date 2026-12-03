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
}));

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
	}: {
		onOpenChange: (open: boolean) => void;
		onAdded: (id: string) => void;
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
		</div>
	),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useRepositories: () => ({
		data: { data: h.rows },
		isLoading: false,
		error: null,
	}),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.rows = [];
	h.navigate.mockClear();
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

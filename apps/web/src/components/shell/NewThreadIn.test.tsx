// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickerList } from "@/components/kit/Picker";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { NewThreadIn } from "./NewThreadIn";

const go = vi.fn();
const page = {
	thread: null as string | null,
	needs: [] as unknown[],
};
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => go }));
vi.mock("@/hooks/use-current-thread", () => ({
	useCurrentThread: () => page.thread,
}));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadListModel: () => ({
		model: {
			needs: page.needs,
			pinned: [],
			settled: [],
			active: [{ id: "t1", thread: { id: "t1", repositoryId: "r3" } }],
		},
	}),
}));
vi.mock("@/lib/lazy", async (real) => ({
	...(await real<typeof import("@/lib/lazy")>()),
	useAfterFirstContent: () => true,
}));

const repo = (id: string, fullName: string) => ({ id, fullName });
const REPOS = [
	repo("r1", "acme/api"),
	repo("r2", "acme/shop"),
	repo("r3", "acme/web"),
];
const serve = (rows: typeof REPOS) =>
	renderWithApp(
		<NewThreadIn
			trigger={<button type="button">New</button>}
			hint="New thread"
		/>,
		{
			api: {
				"repositories.list": { data: rows, total: rows.length },
				"sources.hostImages": { enabled: false },
			},
		},
	);
const options = () =>
	Array.from(
		document.querySelectorAll("[role=option]"),
		(o) => o.querySelector("span.truncate")?.textContent,
	);
const open = async () => {
	await act(async () => {
		await new Promise((r) => setTimeout(r, 50));
	});
	await act(async () => {
		document.querySelector<HTMLButtonElement>("button")?.click();
	});
};
const listed = async () => {
	await open();
	await waitForUi(() => expect(options()).not.toEqual([]));
};
const choose = (name: string) =>
	act(async () =>
		Array.from(document.querySelectorAll<HTMLElement>("[role=option]"))
			.find((o) => o.querySelector("span.truncate")?.textContent === name)
			?.click(),
	);
const key = (k: string) =>
	act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", { key: k, bubbles: true }),
		);
	});

beforeEach(async () => {
	go.mockReset();
	page.thread = null;
	page.needs = [];
	localStorage.clear();
	pickerList.prime(await import("@/components/kit/PickerList"));
});

describe("New thread asks which project first", () => {
	it("lists the last-used project first, then the rest, No project and Add project, and Enter takes the first", async () => {
		localStorage.setItem("pl.lastSubject", "project:r2");
		await serve(REPOS);
		await listed();
		expect(options()).toEqual([
			"acme/shop",
			"acme/api",
			"acme/web",
			"No project",
			"Add project",
		]);
		const field = document.activeElement as HTMLInputElement;
		expect(field.placeholder).toBe("New thread in…");
		await key("Enter");
		expect(go.mock.calls).toEqual([
			[{ to: "/new", search: { project: "r2" } }],
		]);
	});

	it("puts the open thread's project before the last-used one", async () => {
		localStorage.setItem("pl.lastSubject", "project:r2");
		page.thread = "t1";
		await serve(REPOS);
		await listed();
		expect(options().slice(0, 3)).toEqual([
			"acme/web",
			"acme/api",
			"acme/shop",
		]);
	});

	it("puts it first when that thread waits on an answer", async () => {
		localStorage.setItem("pl.lastSubject", "project:r2");
		page.thread = "t2";
		page.needs = [{ id: "t2", thread: { id: "t2", repositoryId: "r3" } }];
		await serve(REPOS);
		await listed();
		expect(options()[0]).toBe("acme/web");
	});

	it.each([
		["No project", { to: "/new", search: { none: true } }],
		[
			"Add project",
			{ to: "/settings", search: { tab: "projects", add: true } },
		],
	])("%s goes where it says", async (name, to) => {
		await serve(REPOS);
		await listed();
		await choose(name);
		expect(go.mock.calls).toEqual([[to]]);
	});

	it("goes straight to the new thread page when there is no project to choose", async () => {
		await serve([]);
		await open();
		expect(go.mock.calls).toEqual([[{ to: "/new", search: {} }]]);
		expect(document.querySelector('[data-testid="new-in"]')).toBeNull();
	});

	it("says the projects did not load, and still starts one without", async () => {
		await renderWithApp(
			<NewThreadIn trigger={<button type="button">New</button>} />,
			{
				api: {
					"repositories.list": () => {
						throw new Error("offline");
					},
					"sources.hostImages": { enabled: false },
				},
			},
		);
		await listed();
		expect(document.querySelector("[role=alert]")?.textContent).toContain(
			"Projects did not load.",
		);
		expect(options()).toEqual(["No project", "Add project"]);
		await choose("No project");
		expect(go.mock.calls).toEqual([[{ to: "/new", search: { none: true } }]]);
	});
});

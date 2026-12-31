// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/wire";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { FilesPane } from "./FilesPane";

vi.mock("./use-file-marks", () => ({ useFileMarks: () => [] }));

const workspace = { layout: "single", cwd: "/w", repos: [] };

const pane = async (threadId: string, api: ApiMap) => {
	const app = await renderWithApp(
		<FilesPane
			threadId={threadId}
			workspace={workspace as unknown as RunWorkspace}
			live={false}
			viewing={null}
			onOpen={() => {}}
			onBack={() => {}}
			onShowChanges={() => {}}
		/>,
		{
			api: {
				"threadFiles.list": () => ({
					state: "ok",
					folders: [],
					files: ["a.txt"],
					stamp: null,
				}),
				...api,
			},
		},
	);
	const at = (id: string) =>
		app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const field = () => at("files-search") as HTMLInputElement;
	const type = (text: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(field(), text);
			field().dispatchEvent(new Event("input", { bubbles: true }));
		});
	return { ...app, at, field, type };
};

it.each([
	["loading while its first turn runs", true, "state-loading"],
	["there is none yet once it is idle", false, "files-none"],
])("a thread with no folder says %s", async (_, live, shown) => {
	const app = await renderWithApp(
		<FilesPane
			threadId="s0"
			workspace={null}
			live={live}
			viewing={null}
			onOpen={() => {}}
			onBack={() => {}}
			onShowChanges={() => {}}
		/>,
	);
	expect(
		[...app.container.querySelectorAll("[data-testid]")].map((el) =>
			el.getAttribute("data-testid"),
		),
	).toEqual([shown]);
});

const found = (path: string) => ({ files: [{ root: ".", path }], total: 1 });

it("results of an earlier search can't be opened while the next one is found", async () => {
	let answer = (_: unknown) => {};
	const next = new Promise((done) => {
		answer = done;
	});
	const { at, type } = await pane("s1", {
		"threadFiles.search": ({ query }) =>
			query.q === "one" ? found("one.txt") : next,
	});
	await type("one");
	await waitForUi(() => expect(at("files-found")?.inert).toBe(false));
	await type("two");
	expect(at("files-found")?.inert).toBe(true);
	answer(found("two.txt"));
	await waitForUi(() => expect(at("files-found")?.inert).toBe(false));
});

it("Escape in the results clears the search and leaves the panel open", async () => {
	const { at, field, type } = await pane("s2", {
		"threadFiles.search": () => found("one.txt"),
	});
	await type("one");
	await waitForUi(() => expect(at("files-found")?.inert).toBe(false));
	const press = new KeyboardEvent("keydown", {
		key: "Escape",
		bubbles: true,
		cancelable: true,
	});
	await act(async () => at("files-found")?.dispatchEvent(press));
	expect(field().value).toBe("");
	expect(document.activeElement).toBe(field());
	// The panel closes only on an Escape nobody took.
	expect(press.defaultPrevented).toBe(true);
});

it("says the folder may be out of date once reading it again fails, until a read works", async () => {
	let down = false;
	const { container, queryClient } = await pane("s3", {
		"threadFiles.list": () => {
			if (down) throw new Error("500");
			return { state: "ok", folders: [], files: ["a.txt"], stamp: null };
		},
	});
	const said = () =>
		container.querySelector('[role="alert"]')?.textContent ?? null;
	await waitForUi(() => expect(queryClient.isFetching()).toBe(0));
	expect(said()).toBe(null);
	down = true;
	await act(() => queryClient.refetchQueries());
	await waitForUi(() => expect(said()).toBe("May be out of dateRetry"));
	down = false;
	await act(async () => container.querySelector("button")?.click());
	await waitForUi(() => expect(said()).toBe(null));
});

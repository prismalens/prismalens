// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import type { RunWorkspace } from "@prismalens/wire";
import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TouchedFile } from "@/lib/run-panel";
import { RunFileTree } from "./RunFileTree";

const model = vi.hoisted(() => ({
	resetPaths: vi.fn(),
	scrollToPath: vi.fn(),
	getItem: vi.fn(() => null),
	getFileTreeContainer: vi.fn<() => HTMLElement | null>(() => null),
}));

vi.mock("@pierre/trees/react", () => ({
	FileTree: () => null,
	useFileTree: () => ({ model }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueries: () => [],
}));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		threadRuns: {
			getTree: { queryOptions: () => ({ queryKey: ["tree"] }) },
		},
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const workspace = {
	repos: [{ name: "repo", head: "a".repeat(40) }],
} as unknown as RunWorkspace;

const touched = (...paths: string[]): TouchedFile[] =>
	paths.map((path) => ({ path, mark: "R" }) as unknown as TouchedFile);

const selected = {
	repo: "repo",
	sha: "a".repeat(40),
	path: "src/b.ts",
	line: null,
	end: null,
};

const tree = (files: TouchedFile[]) => (
	<RunFileTree
		mode="touched"
		runId="run-1"
		workspace={workspace}
		touched={files}
		selected={selected}
		onPick={vi.fn()}
	/>
);

describe("RunFileTree scroll to the selected file (#975)", () => {
	let container: HTMLDivElement;
	let root: Root;
	beforeEach(() => {
		model.scrollToPath.mockClear();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});
	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("does not re-scroll when re-rendered with the same paths", async () => {
		await act(async () => root.render(tree(touched("src/a.ts", "src/b.ts"))));
		expect(model.scrollToPath).toHaveBeenCalledTimes(1);

		await act(async () => root.render(tree(touched("src/a.ts", "src/b.ts"))));
		await act(async () => root.render(tree(touched("src/a.ts", "src/b.ts"))));
		expect(model.scrollToPath).toHaveBeenCalledTimes(1);
	});

	it("scrolls again when the selected file arrives in the tree", async () => {
		await act(async () => root.render(tree(touched("src/a.ts"))));
		expect(model.scrollToPath).not.toHaveBeenCalled();

		await act(async () => root.render(tree(touched("src/a.ts", "src/b.ts"))));
		expect(model.scrollToPath).toHaveBeenCalledWith("src/b.ts", {
			focus: false,
		});
	});
});

describe("RunFileTree in a tab that is hidden and shown", () => {
	let container: HTMLDivElement;
	let drawn: HTMLDivElement;
	let root: Root;
	beforeEach(() => {
		model.resetPaths.mockClear();
		// The library's own tree: rows inside a shadow root.
		drawn = document.createElement("div");
		drawn.attachShadow({ mode: "open" }).innerHTML =
			'<div role="tree"><button role="treeitem" data-item-path="src/a.ts">a</button><button role="treeitem" data-item-path="src/b.ts">b</button></div>';
		document.body.appendChild(drawn);
		model.getFileTreeContainer.mockReturnValue(drawn);
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});
	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		drawn.remove();
		model.getFileTreeContainer.mockReturnValue(null);
	});

	const files = () => touched("src/a.ts", "src/b.ts");
	const show = async (
		o: { hidden?: boolean; back?: typeof selected; files?: TouchedFile[] } = {},
	) => {
		await act(async () => {
			root.render(
				<Activity mode={o.hidden ? "hidden" : "visible"}>
					<RunFileTree
						mode="touched"
						runId="run-1"
						workspace={workspace}
						touched={o.files ?? files()}
						selected={null}
						restore={o.back ?? null}
						onPick={vi.fn()}
					/>
				</Activity>,
			);
		});
		// The row takes focus two frames after the effect.
		await act(() => new Promise((r) => setTimeout(r, 30)));
	};
	const focused = () =>
		drawn.shadowRoot?.activeElement?.getAttribute("data-item-path") ?? null;
	const away = () =>
		(drawn.shadowRoot?.activeElement as HTMLElement | null)?.blur();

	it("lists its paths once, and again only when the list changes", async () => {
		await show();
		await show({ hidden: true });
		await show();
		expect(model.resetPaths.mock.calls).toEqual([[["src/a.ts", "src/b.ts"]]]);

		await show({ files: touched("src/a.ts") });
		expect(model.resetPaths.mock.calls).toEqual([
			[["src/a.ts", "src/b.ts"]],
			[["src/a.ts"]],
		]);
	});

	it("focuses the row of each new file come back from, and does not repeat one", async () => {
		const first = { ...selected, path: "src/a.ts" };
		await show({ back: first });
		expect(focused()).toBe("src/a.ts");

		away();
		await show({ back: first });
		await show({ hidden: true, back: first });
		await show({ back: first });
		expect(focused()).toBe(null);

		await show({ back: { ...selected } });
		expect(focused()).toBe("src/b.ts");
		away();
		await show({ back: { ...first } });
		expect(focused()).toBe("src/a.ts");
	});
});

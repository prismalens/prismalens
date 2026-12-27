// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace, ThreadFile } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { FileView } from "./FileView";

const fixture = vi.hoisted(() => ({
	read: vi.fn(),
	openInEditor: vi.fn(),
	drawn: [] as number[],
}));

vi.mock("@/lib/providers/theme-provider", () => ({
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/lib/open-on-host", () => ({ openInEditor: fixture.openInEditor }));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		threadFiles: {
			read: {
				queryKey: ({ input }: { input: unknown }) => ["file", input],
				call: (input: unknown) => fixture.read(input),
			},
		},
	},
}));
vi.mock("@pierre/diffs/react", () => ({
	CodeView: ({
		items,
	}: {
		items: { file: { contents: string }; version: number }[];
	}) => {
		for (const i of items) fixture.drawn.push(i.version);
		return <pre>{items[0]?.file.contents}</pre>;
	},
	WorkerPoolContextProvider: ({ children }: { children: ReactNode }) =>
		children,
}));

const workspace = {
	layout: "multi",
	cwd: "/w",
	repos: [{ name: "api", dir: "/w/api" }],
} as RunWorkspace;

const pane = () => (
	<FileView
		threadId="t"
		workspace={workspace}
		at={{ root: "api", path: "src/a.ts" }}
		line={7}
		live
		onBack={() => {}}
	/>
);
const answers = (a: ThreadFile) => fixture.read.mockResolvedValue(a);

beforeEach(() => {
	fixture.read.mockReset();
	fixture.openInEditor.mockReset();
	fixture.drawn.length = 0;
});

it("shows the new text once the file changes on disk, as a new version, and keeps it while it stays the same", async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	try {
		answers({ state: "ok", contents: "one", stamp: "1:3" });
		const app = await renderWithApp(pane());
		const code = () =>
			app.container.querySelector('[data-testid="file-view-code"]')
				?.textContent;
		await vi.waitFor(() => expect(code()).toBe("one"));
		const first = fixture.drawn.at(-1);

		answers({ state: "same" });
		await act(() => vi.advanceTimersByTimeAsync(3100));
		expect(fixture.read).toHaveBeenLastCalledWith({
			id: "t",
			root: "api",
			path: "src/a.ts",
			since: "1:3",
		});
		expect(code()).toBe("one");
		expect(fixture.drawn.at(-1)).toBe(first);

		answers({ state: "ok", contents: "two", stamp: "2:3" });
		await act(() => vi.advanceTimersByTimeAsync(3100));
		await vi.waitFor(() => expect(code()).toBe("two"));
		expect(fixture.drawn.at(-1)).not.toBe(first);
	} finally {
		vi.useRealTimers();
	}
});

it.each([
	["gone", "This file was deleted"],
	["outside", "Links outside this folder"],
	["not-a-file", "Not a file"],
	["binary", "Binary file"],
	["too-large", "Too large to show"],
] as const)("says why a file that is %s has no text", async (reason, text) => {
	answers({ state: "unavailable", reason });
	const app = await renderWithApp(pane());
	await vi.waitFor(() =>
		expect(
			app.container.querySelector('[data-testid="file-view-unavailable"]')
				?.textContent,
		).toBe(text),
	);
});

it("opens the editor on the file in its own repository, at the cited line", async () => {
	answers({ state: "ok", contents: "one", stamp: null });
	const app = await renderWithApp(pane());
	await act(async () =>
		app.container
			.querySelector<HTMLElement>('[data-testid="file-view-editor"]')
			?.click(),
	);
	expect(fixture.openInEditor).toHaveBeenCalledWith("t", "src/a.ts", 7, "api");
});

it("Retry reads the file again and leaves the keyboard on Back", async () => {
	fixture.read.mockRejectedValueOnce(new Error("500"));
	const app = await renderWithApp(pane());
	const retry = () =>
		[...app.container.querySelectorAll("button")].find(
			(el) => el.textContent === "Retry",
		);
	await waitForUi(() => expect(retry()?.textContent).toBe("Retry"));
	answers({ state: "ok", contents: "read", stamp: "1:4" });
	retry()?.focus();
	await act(async () => retry()?.click());
	await waitForUi(() =>
		expect(
			app.container.querySelector('[data-testid="file-view-code"]')
				?.textContent,
		).toBe("read"),
	);
	expect(document.activeElement?.getAttribute("data-testid")).toBe(
		"file-view-back",
	);
});

it("stops calling the text current once reading it again fails", async () => {
	answers({ state: "ok", contents: "one", stamp: "1:3" });
	const app = await renderWithApp(pane());
	const code = () =>
		app.container.querySelector('[data-testid="file-view-code"]');
	await waitForUi(() =>
		expect(code()?.getAttribute("aria-label")).toBe("src/a.ts as it is now"),
	);
	fixture.read.mockRejectedValue(new Error("500"));
	await act(() => app.queryClient.refetchQueries());
	await waitForUi(() =>
		expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(
			"May be out of dateRetry",
		),
	);
	expect(code()?.getAttribute("aria-label")).toBe("src/a.ts");
	expect(code()?.textContent).toBe("one");
});

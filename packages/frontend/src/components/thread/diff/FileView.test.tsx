// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace, WorktreeChanges } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { FileView } from "./FileView";

const fixture = vi.hoisted(() => ({
	changes: { repos: [] } as WorktreeChanges,
	read: vi.fn(),
}));

vi.mock("./use-scoped-changes", () => ({
	useScopedChanges: () => ({ data: fixture.changes, isLoading: false }),
}));
vi.mock("@/lib/providers/theme-provider", () => ({
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/hooks/use-toast", () => ({
	useToast: () => ({ toast: () => {} }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		investigations: {
			getChangesFile: {
				queryOptions: ({ input }: { input: { commit: string } }) => ({
					queryKey: ["file", input.commit],
					queryFn: ({ signal }: { signal: AbortSignal }) =>
						fixture.read(signal, input.commit),
				}),
			},
		},
	},
}));
vi.mock("@pierre/diffs/react", () => ({
	CodeView: ({ items }: { items: { file: { contents: string } }[] }) => (
		<pre>{items[0]?.file.contents}</pre>
	),
	WorkerPoolContextProvider: ({ children }: { children: ReactNode }) =>
		children,
}));

it("finishes reading the selected commit when the snapshot refresh reports commit-gone", async () => {
	const reading = Promise.withResolvers<{ state: "ok"; contents: string }>();
	fixture.read.mockImplementation((_signal: AbortSignal, commit: string) =>
		commit === "b".repeat(40)
			? reading.promise
			: Promise.resolve({ state: "ok", contents: "The base commit." }),
	);
	fixture.changes = {
		repos: [
			{
				state: "ok",
				repo: "repo",
				base: "a".repeat(40),
				branch: null,
				files: [],
				additions: 0,
				deletions: 0,
				patch: null,
				omitted: "per-file",
				truncated: false,
				scoped: {
					scope: "uncommitted",
					from: "a".repeat(40),
					to: "b".repeat(40),
					turn: null,
					live: false,
					states: {},
					outside: [],
					skipped: [],
					turns: [],
					revert: null,
					interrupted: [],
				},
			},
		],
	};
	const pane = () => (
		<FileView
			runId="run"
			threadId="run"
			workspace={{ layout: "single" } as RunWorkspace}
			repo="repo"
			path="README.txt"
			line={null}
			live={false}
		/>
	);
	const app = await renderWithApp(pane());
	expect(fixture.read).toHaveBeenCalledTimes(1);
	fixture.changes = {
		repos: [{ state: "unavailable", repo: "repo", reason: "commit-gone" }],
	};
	await app.rerender(pane());
	expect(fixture.read.mock.calls[0]?.[0].aborted).toBe(false);
	await act(async () => {
		reading.resolve({
			state: "ok",
			contents: "Read this from the local checkout.",
		});
	});
	await vi.waitFor(() => {
		expect(
			app.container.querySelector('[data-testid="file-view-code"]')
				?.textContent,
		).toBe("Read this from the local checkout.");
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { DiffSurface } from "./DiffSurface";

it("an unsaved earlier turn says so, and the picker still names it among the run's turns", async () => {
	const app = await renderWithApp(
		<DiffSurface
			runId="run-1"
			threadId="run-1"
			live={false}
			workspace={{ layout: "single", cwd: "/w", repos: [] } as RunWorkspace}
			search={{ scope: "turn", turn: 4 }}
			onSearch={() => {}}
		/>,
		{
			api: {
				"investigations.getChanges": ({
					query,
				}: {
					query: { scope?: string };
				}) => ({
					repos: [
						query.scope === "all"
							? {
									state: "ok",
									repo: "repo",
									files: [],
									scoped: {
										turns: [
											{ seq: 4, ended: false },
											{ seq: 9, ended: true },
										],
									},
								}
							: { state: "unavailable", repo: "repo", reason: "no-snapshot" },
					],
				}),
			},
		},
	);
	const text = (id: string) =>
		app.container.querySelector(`[data-testid="${id}"]`)?.textContent;
	// No gap between ticks: a query that lands outside act warns and fails CI.
	for (let i = 0; i < 100 && !text("diff-scope")?.includes("Turn 1"); i++)
		await act(() => new Promise((done) => setTimeout(done, 0)));
	expect(text("diff-scope")).toContain("Turn 1");
	expect(text("diff-unavailable")).toBe(
		"This turn was not saved, so its changes can't be shown or undone",
	);
});

it("Changes names both repositories and offers Restore files for a group interrupted after the first write", async () => {
	const repos = ["alpha", "beta"].map((name) => ({ name }));
	const app = await renderWithApp(
		<DiffSurface
			runId="run-1"
			threadId="run-1"
			live={false}
			workspace={{ layout: "multi", cwd: "/w", repos } as RunWorkspace}
			search={{ scope: "all" }}
			onSearch={() => {}}
		/>,
		{
			api: {
				"investigations.getChanges": () => ({
					repos: repos.map(({ name }) => ({
						state: "ok",
						repo: name,
						files: [],
						scoped: {
							scope: "all",
							from: "abc",
							turns: [],
							interrupted: name === "alpha" ? ["turn-123"] : [],
						},
					})),
				}),
			},
		},
	);
	const restore = () =>
		Array.from(app.container.querySelectorAll("button")).find(
			(b) => b.textContent === "Restore files",
		);
	for (let i = 0; i < 100 && !restore(); i++)
		await act(() => new Promise((done) => setTimeout(done, 0)));
	expect(restore()?.parentElement?.textContent).toContain(
		"An interrupted change may have left files partly restored in alpha, beta.",
	);
	expect(restore()?.disabled).toBe(false);
});

it("keeps the repository picked in Changes when the tab is left and opened again", async () => {
	const repos = ["alpha", "beta"].map((name) => ({ name }));
	const api = {
		"investigations.getChanges": () => ({
			repos: repos.map(({ name }) => ({
				state: "ok",
				repo: name,
				files: [],
				scoped: { scope: "all", from: "abc", turns: [], interrupted: [] },
			})),
		}),
	};
	const surface = (
		<DiffSurface
			runId="run-keep"
			threadId="thread-keep"
			live={false}
			workspace={{ layout: "multi", cwd: "/w", repos } as RunWorkspace}
			search={{ scope: "all" }}
			onSearch={() => {}}
		/>
	);
	const first = await renderWithApp(surface, { api });
	const trigger = () =>
		first.container.querySelector<HTMLElement>('[aria-label^="Repository: "]');
	for (let i = 0; i < 100 && !trigger(); i++)
		await act(() => new Promise((done) => setTimeout(done, 0)));
	expect(trigger()?.getAttribute("aria-label")).toBe("Repository: alpha");
	await act(async () => trigger()?.click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const beta = [
		...document.querySelectorAll<HTMLElement>(
			'[data-testid="diff-repo-option"]',
		),
	].find((o) => o.textContent?.includes("beta"));
	await act(async () => beta?.click());
	expect(trigger()?.getAttribute("aria-label")).toBe("Repository: beta");
	await first.unmount();

	const again = await renderWithApp(surface, { api });
	const back = () =>
		again.container.querySelector<HTMLElement>('[aria-label^="Repository: "]');
	for (let i = 0; i < 100 && !back(); i++)
		await act(() => new Promise((done) => setTimeout(done, 0)));
	expect(back()?.getAttribute("aria-label")).toBe("Repository: beta");
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAppCommand } from "@/lib/app-commands";
import { renderHookWithApp } from "@/test/render";
import { useThreadPanes } from "./use-thread-panes";

const API = {
	"terminal.availability": { available: true },
};

beforeEach(() => {
	window.localStorage.clear();
});

const mount = (o: {
	subject?: string | null;
	workspace: boolean;
	folder?: boolean;
	show?: Parameters<typeof useThreadPanes>[0]["show"];
}) =>
	renderHookWithApp(
		() =>
			useThreadPanes({
				subject: o.subject ?? null,
				workspace: o.workspace,
				folder: o.folder ?? o.workspace,
				show: o.show ?? vi.fn(),
			}),
		{ api: API },
	);
const toolOf = (
	result: Awaited<ReturnType<typeof mount>>["result"],
	id: string,
) => result.current.tools.find((t) => t.id === id);

describe("useThreadPanes", () => {
	it("opens Changes and Files by their keys in a worktree", async () => {
		const show = vi.fn();
		const { result } = await mount({ workspace: true, show });
		expect(toolOf(result, "changes")?.unavailable).toBeUndefined();
		expect(toolOf(result, "files")?.unavailable).toBeUndefined();

		act(() => {
			expect(runAppCommand("paneChanges")).toBe(true);
		});
		act(() => {
			expect(runAppCommand("paneFiles")).toBe(true);
		});
		expect(show.mock.calls).toEqual([
			[{ panel: "changes" }, { from: "key" }],
			[{ panel: "files" }, { from: "key" }],
		]);
	});

	it("gates Changes with no-worktree reason while allowing Files in a plain folder", async () => {
		const show = vi.fn();
		const { result } = await mount({ workspace: false, folder: true, show });
		expect(toolOf(result, "changes")?.unavailable?.why).toBe(
			"This thread has no code worktree.",
		);
		expect(toolOf(result, "files")?.unavailable).toBeUndefined();

		expect(runAppCommand("paneChanges")).toBe(false);
		act(() => {
			expect(runAppCommand("paneFiles")).toBe(true);
		});
		expect(show.mock.calls).toEqual([[{ panel: "files" }, { from: "key" }]]);
	});

	it("gates both Changes and Files with no folder", async () => {
		const show = vi.fn();
		const { result } = await mount({ workspace: false, show });
		expect(toolOf(result, "changes")?.unavailable?.why).toBe(
			"This thread has no code worktree.",
		);
		expect(toolOf(result, "files")?.unavailable?.why).toBe(
			"This thread has no code worktree.",
		);

		expect(runAppCommand("paneChanges")).toBe(false);
		expect(runAppCommand("paneFiles")).toBe(false);
		expect(show).not.toHaveBeenCalled();
	});

	it.each([null, "Project"])(
		"lists the six offered types with their label, keys and action on a thread about %s",
		async (subject) => {
			const { result } = await mount({ subject, workspace: true });
			expect(
				result.current.tools.map((t) => [t.id, t.label, t.keys, t.action]),
			).toEqual([
				["browser", "Browser", "Alt+4", "app.paneBrowser"],
				["terminal", "Terminal", "Ctrl+`", "app.terminal"],
				["changes", "Changes", "Alt+2", "app.paneChanges"],
				["files", "Files", "Alt+3", "app.paneFiles"],
				["pull-requests", "Pull requests", "Alt+1", "app.panePulls"],
				["sub-agents", "Sub-agents", "Alt+5", "app.paneSubagents"],
			]);
		},
	);

	it("says why a type with no code cannot open, what to do, and in three words", async () => {
		const { result } = await mount({ workspace: false });
		const off = {
			why: "This thread has no code worktree.",
			next: "Start a thread from a project to get one.",
			short: "No code here",
		};
		expect(toolOf(result, "changes")?.unavailable).toEqual(off);
		expect(toolOf(result, "files")?.unavailable).toEqual(off);
		expect(toolOf(result, "browser")?.unavailable).toBeUndefined();
	});

	it("opens the kind tab by its command on a thread with a subject", async () => {
		const show = vi.fn();
		await mount({ subject: "Project", workspace: false, show });
		act(() => {
			expect(runAppCommand("paneKind")).toBe(true);
		});
		expect(show.mock.calls).toEqual([[{ panel: "kind" }, { from: "key" }]]);
	});

	it("has no kind command without a subject, and no details command at all", async () => {
		const show = vi.fn();
		await mount({ workspace: true, show });
		expect(runAppCommand("paneKind")).toBe(false);
		expect(runAppCommand("paneDetails" as never)).toBe(false);
		expect(show).not.toHaveBeenCalled();
	});
});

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

	it("lists the tools in order with their label and keys, the kind tool only with a subject", async () => {
		const listed = async (subject: string | null) => {
			const { result } = await mount({ subject, workspace: true });
			return result.current.tools.map((t) => [t.id, t.label, t.keys]);
		};
		const always = [
			["browser", "Browser", ["Alt", "4"]],
			["terminal", "Terminal", ["Ctrl", "`"]],
			["changes", "Changes", ["Alt", "2"]],
			["files", "Files", ["Alt", "3"]],
			["pull-requests", "Pull requests", ["Alt", "1"]],
			["sub-agents", "Sub-agents", ["Alt", "5"]],
			["details", "Details", []],
		];

		expect(await listed("Project")).toEqual([
			...always,
			["kind", "Project", []],
		]);
		expect(await listed(null)).toEqual(always);
	});

	it.each(["Project", "Runs"])(
		"offers the %s tab and opens it at the address ?panel=kind reads as",
		async (subject) => {
			const show = vi.fn();
			const { result } = await mount({ subject, workspace: false, show });
			expect(toolOf(result, "kind")?.label).toBe(subject);
			expect(toolOf(result, "kind")?.unavailable).toBeUndefined();
			act(() => result.current.open("kind"));
			expect(show.mock.calls).toEqual([[{ panel: "kind" }, { from: "plus" }]]);
		},
	);
});

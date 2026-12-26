// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAppCommand } from "@/lib/app-commands";
import { renderHookWithApp } from "@/test/render";
import type { PanelTab } from "./panel-model";
import { useThreadPanes } from "./use-thread-panes";

const API = {
	"terminal.availability": { available: true },
};

beforeEach(() => {
	window.localStorage.clear();
});

describe("useThreadPanes", () => {
	it("enables both Changes and Files when workspace is true and folder is omitted", async () => {
		const onOpen = vi.fn();
		const { result } = await renderHookWithApp(
			() =>
				useThreadPanes({
					threadId: "th-git",
					tabs: [{ id: "pull-requests", label: "Pull requests" }],
					workspace: true,
					onOpen,
				}),
			{ api: API },
		);

		const changes = result.current.tools.find((t) => t.id === "changes");
		const files = result.current.tools.find((t) => t.id === "files");
		expect(changes?.unavailable).toBeUndefined();
		expect(files?.unavailable).toBeUndefined();

		act(() => {
			expect(runAppCommand("paneChanges")).toBe(true);
		});
		expect(onOpen).toHaveBeenCalledWith("changes");
		expect(result.current.layout.opened).toEqual(["changes"]);

		act(() => {
			expect(runAppCommand("paneFiles")).toBe(true);
		});
		expect(onOpen).toHaveBeenCalledWith("files");
		expect(result.current.layout.opened).toEqual(["changes", "files"]);
	});

	it("gates Changes with no-worktree reason while allowing Files when workspace is false and folder is true", async () => {
		const onOpen = vi.fn();
		const { result } = await renderHookWithApp(
			() =>
				useThreadPanes({
					threadId: "th-folder",
					tabs: [{ id: "pull-requests", label: "Pull requests" }],
					workspace: false,
					folder: true,
					onOpen,
				}),
			{ api: API },
		);

		const changes = result.current.tools.find((t) => t.id === "changes");
		const files = result.current.tools.find((t) => t.id === "files");
		expect(changes?.unavailable?.why).toBe("This thread has no code worktree.");
		expect(files?.unavailable).toBeUndefined();

		expect(runAppCommand("paneChanges")).toBe(false);
		act(() => {
			expect(runAppCommand("paneFiles")).toBe(true);
		});
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith("files");
		expect(result.current.layout.opened).toEqual(["files"]);
	});

	it("gates both Changes and Files when workspace is false and folder is omitted", async () => {
		const onOpen = vi.fn();
		const { result } = await renderHookWithApp(
			() =>
				useThreadPanes({
					threadId: "th-none",
					tabs: [{ id: "pull-requests", label: "Pull requests" }],
					workspace: false,
					onOpen,
				}),
			{ api: API },
		);

		const changes = result.current.tools.find((t) => t.id === "changes");
		const files = result.current.tools.find((t) => t.id === "files");
		expect(changes?.unavailable?.why).toBe("This thread has no code worktree.");
		expect(files?.unavailable?.why).toBe("This thread has no code worktree.");

		expect(runAppCommand("paneChanges")).toBe(false);
		expect(runAppCommand("paneFiles")).toBe(false);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("lists the tools in order with their label and keys, the kind tool only with a kind tab", async () => {
		const listed = async (tabs: PanelTab[]) => {
			const { result } = await renderHookWithApp(
				() =>
					useThreadPanes({
						threadId: "th-list",
						tabs,
						workspace: true,
						onOpen: vi.fn(),
					}),
				{ api: API },
			);
			return result.current.tools.map((t) => [t.id, t.label, t.keys]);
		};
		const always = [
			["changes", "Changes", ["Alt", "2"]],
			["files", "Files", ["Alt", "3"]],
			["browser", "Browser", ["Alt", "4"]],
			["terminal", "Terminal", ["Ctrl", "`"]],
		];

		expect(await listed([{ id: "kind", label: "Project" }])).toEqual([
			...always,
			["kind", "Project", ["Alt", "5"]],
		]);
		expect(
			await listed([{ id: "pull-requests", label: "Pull requests" }]),
		).toEqual(always);
	});
});

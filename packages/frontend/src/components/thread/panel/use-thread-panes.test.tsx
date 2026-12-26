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

	it("offers the same six types, in order with the action that opens each, whatever the thread is about", async () => {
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
			return result.current.tools.map((t) => [t.id, t.label, t.action]);
		};
		const six = [
			["browser", "Browser", "app.paneBrowser"],
			["terminal", "Terminal", "app.terminal"],
			["changes", "Changes", "app.paneChanges"],
			["files", "Files", "app.paneFiles"],
			["pull-requests", "Pull requests", "app.panePulls"],
			["sub-agents", "Sub-agents", "app.paneSubagents"],
		];
		expect(await listed([{ id: "kind", label: "Project" }])).toEqual(six);
		expect(await listed([])).toEqual(six);
	});

	it.each([
		["panePulls", "pull-requests"],
		["paneSubagents", "sub-agents"],
	] as const)(
		"%s opens the %s list in a thread with no code",
		async (command, pane) => {
			const onOpen = vi.fn();
			await renderHookWithApp(
				() =>
					useThreadPanes({
						threadId: "th-lists",
						tabs: [],
						workspace: false,
						onOpen,
					}),
				{ api: API },
			);
			act(() => {
				expect(runAppCommand(command)).toBe(true);
			});
			expect(onOpen.mock.calls).toEqual([[pane]]);
		},
	);

	it("paneKind opens the kind tab only in a thread that is about something", async () => {
		const onOpen = vi.fn();
		const mount = (tabs: PanelTab[]) =>
			renderHookWithApp(
				() =>
					useThreadPanes({
						threadId: "th-kind",
						tabs,
						workspace: false,
						onOpen,
					}),
				{ api: API },
			);
		const plain = await mount([]);
		expect(runAppCommand("paneKind")).toBe(false);
		await plain.unmount();
		await mount([{ id: "kind", label: "Project" }]);
		act(() => {
			expect(runAppCommand("paneKind")).toBe(true);
		});
		expect(onOpen.mock.calls).toEqual([["kind"]]);
	});
});

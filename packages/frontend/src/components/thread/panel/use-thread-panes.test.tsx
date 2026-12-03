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

describe("useThreadPanes", () => {
	it("enables both Changes and Files when workspace is true and folder is omitted", async () => {
		const onOpen = vi.fn();
		const { result } = await renderHookWithApp(
			() =>
				useThreadPanes({
					threadId: "th-git",
					tabs: [{ id: "thread", label: "Details" }],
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
					tabs: [{ id: "thread", label: "Details" }],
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
					tabs: [{ id: "thread", label: "Details" }],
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
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, expect, it } from "vitest";
import { keepThreadView } from "@/lib/reading-place";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";
import { renderHookWithApp } from "@/test/render";
import { threadLanding, useKeptPlace } from "./thread-landing";

const place = { key: "main:7", row: "main-7", top: 12 };
afterEach(() => {
	window.location.hash = "";
});

it("asks for the place you left, and for the first unseen event if that is gone", () => {
	expect(threadLanding("fresh")).toEqual({ position: "unread" });
	keepThreadView("left", { place });
	expect(threadLanding("left")).toEqual({ at: "main:7", position: "unread" });
	window.location.hash = "#item-main:3";
	expect(threadLanding("left")).toEqual({ at: "main:3" });
});

const window_ = (source: string, landing: string | null) =>
	({ source, landing }) as unknown as ThreadWindow;

it.each([
	["until the server answers", "snapshot", null, place],
	["once the server opens there", "server", "main:7", place],
	["never when the server opens elsewhere", "server", "main:1", null],
	["never when the server opens at the end", "server", null, null],
])("keeps the place %s", async (_case, source, landing, kept) => {
	const { result } = await renderHookWithApp(() =>
		useKeptPlace(place, window_(source, landing)),
	);
	expect(result.current).toEqual(kept);
});

it("still keeps it when the window opens again elsewhere", async () => {
	let win = window_("server", "main:7");
	const { result, rerender } = await renderHookWithApp(() =>
		useKeptPlace(place, win),
	);
	win = window_("server", "main:90");
	await rerender();
	expect(result.current).toEqual(place);
});

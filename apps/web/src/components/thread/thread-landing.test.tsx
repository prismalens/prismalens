// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it } from "vitest";
import { keepThreadView } from "@/lib/reading-place";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";
import { renderHookWithApp } from "@/test/render";
import { threadLanding, useKeptPlace } from "./thread-landing";

const host = new QueryClient();

const place = { key: "main:7", row: "main-7", top: 12 };
afterEach(() => {
	window.location.hash = "";
});

it("asks for the place you left, and for the first unseen event if that is gone", () => {
	expect(threadLanding(host, "fresh")).toEqual({ position: "unread" });
	keepThreadView(host, "left", { place });
	expect(threadLanding(host, "left")).toEqual({
		at: "main:7",
		position: "unread",
	});
	window.location.hash = "#item-main:3";
	expect(threadLanding(host, "left")).toEqual({ at: "main:3" });
});

const window_ = (source: string, keys: string[]) =>
	({ source, items: keys.map((key) => ({ key })) }) as unknown as ThreadWindow;

it.each([
	["until the server answers", "snapshot", ["main:1"], place],
	["once the server's page holds it", "server", ["main:1", "main:7"], place],
	["never when the server's page lacks it", "server", ["main:1"], null],
])("keeps the place %s", async (_case, source, keys, kept) => {
	const { result } = await renderHookWithApp(() =>
		useKeptPlace(place, window_(source, keys)),
	);
	expect(result.current).toEqual(kept);
});

it("still keeps it when a later page no longer holds it", async () => {
	let win = window_("server", ["main:7"]);
	const { result, rerender } = await renderHookWithApp(() =>
		useKeptPlace(place, win),
	);
	win = window_("server", ["main:90"]);
	await rerender();
	expect(result.current).toEqual(place);
});

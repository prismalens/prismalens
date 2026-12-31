// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ChunkUnavailable } from "@/lib/chunk-load";
import { ChunkFaults, lazyPart } from "@/lib/lazy";
import { renderWithApp } from "@/test/render";
import { FaultBoundary } from "./Fault";

function Throws({ error }: { error: unknown }): never {
	throw error;
}

afterEach(() => vi.restoreAllMocks());

it("a part that could not load after a restart says so with Reload, never its crash notice (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const reload = vi.fn();
	vi.stubGlobal("location", {
		...window.location,
		reload,
		pathname: "/threads/t1",
	});
	const { container } = await renderWithApp(
		<FaultBoundary place="panel">
			<Throws
				error={
					new ChunkUnavailable(
						"PrismaLens restarted with a new version and this part could not load.",
					)
				}
			/>
		</FaultBoundary>,
	);

	const notice = container.querySelector('[data-testid="fault"]');
	expect(notice?.getAttribute("data-place")).toBe("restarted");
	expect(notice?.querySelector("h2")?.textContent).toBe(
		"Part of this page could not load",
	);
	expect(notice?.querySelector("p")?.textContent).toBe(
		"PrismaLens restarted or could not be reached. Your threads and drafts are kept; reload when it is back.",
	);
	const retry = container.querySelector<HTMLButtonElement>(
		'[data-testid="fault-retry"]',
	);
	expect(retry?.textContent).toBe("Reload");
	await act(async () => retry?.click());
	expect(reload).toHaveBeenCalledTimes(1);
	vi.unstubAllGlobals();
});

it("any other crash keeps its place's notice", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const { container } = await renderWithApp(
		<FaultBoundary place="panel">
			<Throws error={new ReferenceError("x is not defined")} />
		</FaultBoundary>,
	);

	const notice = container.querySelector('[data-testid="fault"]');
	expect(notice?.getAttribute("data-place")).toBe("panel");
	expect(notice?.querySelector("h2")?.textContent).toBe(
		"This panel stopped showing",
	);
});

it("a lazy pane whose chunk could not load reaches its boundary's Reload, never a placeholder that stays (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const Pane = lazyPart(
		() =>
			Promise.reject(
				new ChunkUnavailable(
					"PrismaLens could not be reached to load this part of the page.",
				),
			),
		<span data-testid="placeholder">Loading</span>,
		{ now: true },
	);
	const { container } = await renderWithApp(
		<FaultBoundary place="panel">
			<Pane />
		</FaultBoundary>,
	);

	await vi.waitFor(() =>
		expect(
			container
				.querySelector('[data-testid="fault"]')
				?.getAttribute("data-place"),
		).toBe("restarted"),
	);
	expect(container.querySelector('[data-testid="placeholder"]')).toBeNull();
});

it("an optional shell part whose chunk could not load leaves the page working, never its boundary (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const Shortcuts = lazyPart(
		() =>
			Promise.reject(
				new ChunkUnavailable(
					"PrismaLens could not be reached to load this part of the page.",
				),
			),
		null,
		{ now: true },
	);
	const { container } = await renderWithApp(
		<>
			<ChunkFaults>
				<span data-testid="composer">Composer</span>
			</ChunkFaults>
			<Shortcuts />
		</>,
	);

	await act(() => new Promise((r) => setTimeout(r, 20)));
	expect(container.querySelector('[data-testid="fault"]')).toBeNull();
	expect(container.querySelector('[data-testid="composer"]')?.textContent).toBe(
		"Composer",
	);
});

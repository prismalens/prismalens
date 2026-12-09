// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ChunkUnavailable } from "@/lib/chunk-load";
import { renderWithApp } from "@/test/render";
import { FaultBoundary } from "./Fault";

function Throws({ error }: { error: unknown }): never {
	throw error;
}

afterEach(() => vi.restoreAllMocks());

it("a part that could not load after a restart reads PrismaLens restarted with Reload, never its crash notice (#1334 L3)", async () => {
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
	expect(notice?.querySelector("h2")?.textContent).toBe("PrismaLens restarted");
	expect(notice?.querySelector("p")?.textContent).toBe(
		"Part of this page could not load in the meantime. Reload when PrismaLens is back; your threads and drafts are kept.",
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

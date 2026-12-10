// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import { ChunkUnavailable } from "@/lib/chunk-load";
import { ChunkFaults } from "@/lib/lazy";
import { renderWithApp } from "@/test/render";
import { FaultNotice } from "./Fault";

// The copy button's chunk is gone: its import fails as a lost chunk does.
vi.mock("./FaultDetail", () => ({
	get FaultDetail() {
		throw new ChunkUnavailable(
			"PrismaLens could not be reached to load this part of the page.",
		);
	},
}));

it("a notice whose copy button could not load keeps its plain detail, inside a page that takes chunk faults (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const { container } = await renderWithApp(
		<div data-testid="page">
			<ChunkFaults>
				<FaultNotice
					place="panel"
					error={new Error("The panel broke.")}
					onRetry={() => {}}
				/>
			</ChunkFaults>
		</div>,
	);

	await act(() => new Promise((r) => setTimeout(r, 20)));
	const notices = container.querySelectorAll('[data-testid="fault"]');
	expect(notices).toHaveLength(1);
	expect(notices[0]?.getAttribute("data-place")).toBe("panel");
	expect(
		container.querySelector('[data-testid="fault-details"] pre')?.textContent,
	).toContain("The panel broke.");
});

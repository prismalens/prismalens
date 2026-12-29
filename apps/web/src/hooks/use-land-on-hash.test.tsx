// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { useLandOnHash } from "./use-land-on-hash";

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => "target",
}));

afterEach(() => {
	vi.restoreAllMocks();
});

function Page() {
	const frame = useLandOnHash();
	return (
		<div ref={frame}>
			<div id="target" />
		</div>
	);
}

/** happy-dom lays nothing out, so the two heights are given. */
async function land(rowHeight: number, scrollerHeight: number) {
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
		rowHeight,
	);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
		scrollerHeight,
	);
	const scroll = vi
		.spyOn(HTMLElement.prototype, "scrollIntoView")
		.mockImplementation(() => {});
	await renderWithApp(<Page />);
	return scroll;
}

describe("useLandOnHash", () => {
	it("scrolls a section taller than its scroller to its start", async () => {
		const scroll = await land(900, 500);
		expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "start" });
	});

	it("scrolls a shorter row to the centre", async () => {
		const scroll = await land(60, 500);
		expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "center" });
	});
});

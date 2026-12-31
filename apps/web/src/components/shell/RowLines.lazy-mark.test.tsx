// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const draw = (el: ReactElement) => act(() => root.render(el));

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("RowProjectMark lazy badge", () => {
	it("renders a size-3.5 placeholder and sr-only project name before first content, then swaps to the same-sized monogram mark", async () => {
		vi.resetModules();
		const { holdForFirstPaint, markFirstContent } = await import(
			"@/lib/first-paint"
		);
		const { RowProjectMark } = await import("./RowLines");

		holdForFirstPaint("/");
		await draw(
			<RowProjectMark
				t={{ projectName: "acme/cart", repositoryId: "r1" }}
				named={false}
			/>,
		);

		expect(host.querySelector('[data-testid="project-mark"]')).toBeNull();
		const pending = host.querySelector('[data-testid="project-mark-pending"]');
		expect(pending?.tagName).toBe("SPAN");
		expect(pending?.getAttribute("aria-hidden")).toBe("true");
		expect(pending?.className).toBe(
			"size-3.5 shrink-0 rounded-[4px] bg-surface-3",
		);

		const srName = host.querySelector('[data-testid="row-project-name"]');
		expect(srName?.className).toContain("sr-only");
		expect(srName?.textContent).toBe("Project acme/cart, ");

		await act(async () => markFirstContent());
		await waitForUi(() => {
			expect(
				host
					.querySelector('[data-testid="project-mark"]')
					?.getAttribute("data-mark"),
			).toBe("monogram");
		});

		expect(
			host.querySelector('[data-testid="project-mark-pending"]'),
		).toBeNull();
		const mark = host.querySelector('[data-testid="project-mark"]');
		expect(mark?.tagName).toBe("SPAN");
		expect(mark?.textContent).toBe("C");
		expect(mark?.className).toContain("size-3.5");
		expect(mark?.className).toContain("rounded-[4px]");
	});

	it("renders the placeholder first and then the image from RowProjectIcons", async () => {
		vi.resetModules();
		const { holdForFirstPaint, markFirstContent } = await import(
			"@/lib/first-paint"
		);
		const { RowProjectIcons, RowProjectMark } = await import("./RowLines");

		holdForFirstPaint("/");
		await draw(
			<RowProjectIcons.Provider
				value={new Map([["r1", { iconUrl: "https://x/cart.png" }]])}
			>
				<RowProjectMark
					t={{ projectName: "acme/cart", repositoryId: "r1" }}
					named={true}
				/>
			</RowProjectIcons.Provider>,
		);

		expect(host.querySelector('[data-testid="project-mark"]')).toBeNull();
		const pending = host.querySelector('[data-testid="project-mark-pending"]');
		expect(pending?.className).toBe(
			"size-3.5 shrink-0 rounded-[4px] bg-surface-3",
		);
		expect(host.querySelector('[data-testid="row-project-name"]')).toBeNull();

		await act(async () => markFirstContent());
		await waitForUi(() => {
			expect(
				host
					.querySelector('[data-testid="project-mark"]')
					?.getAttribute("data-mark"),
			).toBe("image");
		});

		expect(
			host.querySelector('[data-testid="project-mark-pending"]'),
		).toBeNull();
		const mark = host.querySelector('[data-testid="project-mark"]');
		expect(mark?.tagName).toBe("IMG");
		expect(mark?.getAttribute("src")).toBe("https://x/cart.png");
		expect(mark?.className).toContain("size-3.5");
		expect(mark?.className).toContain("rounded-[4px]");
	});
});

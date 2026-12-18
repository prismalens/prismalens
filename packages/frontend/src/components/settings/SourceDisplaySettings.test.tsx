// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceDisplayGroup } from "./SourceDisplaySettings";

const setImagesSpy = vi.fn();
let mockHostImages = true;
const mockOperator = { managesPairing: true };

vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useThreadContextSettings: () => ({ data: undefined, isPending: false }),
	useUpdateThreadContextSettings: () => ({ mutate: vi.fn(), isPending: false }),
	useHostImages: () => mockHostImages,
	useSetHostImages: () => ({
		mutate: setImagesSpy,
		isPending: false,
	}),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => mockOperator,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	setImagesSpy.mockClear();
	mockHostImages = true;
	mockOperator.managesPairing = true;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("SourceDisplaySettings", () => {
	it("holds only the images switch: the pull request switches moved to Settings → Pull requests", async () => {
		await act(async () => {
			root.render(<SourceDisplayGroup />);
		});
		const ids = Array.from(container.querySelectorAll("[data-testid]")).map(
			(el) => el.getAttribute("data-testid"),
		);
		expect(ids).toContain("sources-host-images");
		expect(ids).not.toContain("sources-pr-status");
		expect(ids).not.toContain("sources-rerun-checks");
		expect(container.textContent).not.toContain("Follow pull requests");
		expect(container.textContent).not.toContain("Re-run checks");
	});

	it("checks images switch when useHostImages returns true and toggles to disabled on click", async () => {
		mockHostImages = true;

		await act(async () => {
			root.render(<SourceDisplayGroup />);
		});

		const imagesSwitch = container.querySelector<HTMLButtonElement>(
			'[data-testid="sources-host-images"]',
		);
		expect(imagesSwitch?.getAttribute("aria-checked")).toBe("true");

		await act(async () => {
			imagesSwitch?.click();
		});
		expect(setImagesSpy).toHaveBeenCalledWith({ enabled: false });
	});
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrDefaults, SourceDisplayGroup } from "./SourceDisplaySettings";

const setImagesSpy = vi.fn();
let mockHostImages = true;
const mockOperator = { managesPairing: true };
const updateSpy = vi.fn();
let mockUpdatePending = false;
let mockContext: unknown;

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => mockHostImages,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useThreadContextSettings: () => ({
		data: mockContext,
		status: mockContext ? "success" : "pending",
		fetchStatus: "idle",
		refetch: vi.fn(),
		errorUpdateCount: 0,
		isPending: false,
	}),
	useUpdateThreadContextSettings: () => ({
		mutate: updateSpy,
		isPending: mockUpdatePending,
		isError: false,
	}),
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
	updateSpy.mockClear();
	mockUpdatePending = false;
	mockContext = undefined;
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
		expect(ids.filter((id) => id === "sources-host-images")).toHaveLength(1);
		expect(container.querySelectorAll('[role="switch"]')).toHaveLength(1);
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

	describe("project defaults Reset (#1598)", () => {
		const resets = () =>
			Array.from(container.querySelectorAll("button")).filter(
				(b) => b.textContent?.trim() === "Reset",
			);
		const renderProject = async () => {
			mockContext = { prProjects: { "proj-1": { prDraft: true } } };
			await act(async () => {
				root.render(<PrDefaults projectId="proj-1" />);
			});
		};

		it("offers Reset for a project value the host can change, and sends the project's map without it", async () => {
			await renderProject();
			expect(resets()).toHaveLength(1);
			await act(async () => resets()[0]?.click());
			expect(updateSpy).toHaveBeenCalledWith({ prProjects: {} });
		});

		it("resetting one project value keeps its sibling override and other projects' overrides", async () => {
			mockContext = {
				prProjects: {
					"proj-1": { prDraft: true, prSettle: false },
					"proj-2": { prDraft: false },
				},
			};
			await act(async () => {
				root.render(<PrDefaults projectId="proj-1" />);
			});
			expect(resets()).toHaveLength(2);
			await act(async () => resets()[0]?.click());
			expect(updateSpy).toHaveBeenCalledWith({
				prProjects: {
					"proj-1": { prSettle: false },
					"proj-2": { prDraft: false },
				},
			});
		});

		it("offers no Reset while a save is pending", async () => {
			mockUpdatePending = true;
			await renderProject();
			expect(resets()).toHaveLength(0);
		});

		it("offers no Reset when this computer does not manage the host", async () => {
			mockOperator.managesPairing = false;
			await renderProject();
			expect(resets()).toHaveLength(0);
		});
	});
});

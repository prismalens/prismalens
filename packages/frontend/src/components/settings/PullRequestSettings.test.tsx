// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** PRVIEW 1 (X9) Settings → Pull requests: PullRequestSettings holds the pull request controls. */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullRequestSettings } from "./SourceDisplaySettings";

const updateContextSpy = vi.fn();
const harnessMutateSpy = vi.fn();
const harnessMutateAsyncSpy = vi.fn();
let mockContext:
	| { prStatus: boolean; editor: string; rerunChecks: boolean }
	| undefined;
let mockHosts: { data: unknown[] | undefined } = { data: [] };
const mockHarnessSettings: Record<string, unknown> = {};
const mockOperator = { managesPairing: true };

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => true,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useThreadContextSettings: () => ({ data: mockContext, isPending: false }),
	useUpdateThreadContextSettings: () => ({
		mutate: updateContextSpy,
		isPending: false,
	}),
	useGitHosts: () => mockHosts,
	useSetHostImages: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/api/hooks", () => ({
	useHarnessSettings: () => ({ data: mockHarnessSettings, isLoading: false }),
	useUpdateHarnessSettings: () => ({
		mutate: harnessMutateSpy,
		mutateAsync: harnessMutateAsyncSpy,
		isPending: false,
		error: null,
	}),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => mockOperator,
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		search,
		...rest
	}: {
		children?: ReactNode;
		to: string;
		search?: Record<string, string>;
	}) => (
		<a href={`${to}?${new URLSearchParams(search).toString()}`} {...rest}>
			{children}
		</a>
	),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (typeof Element.prototype.hasPointerCapture === "undefined") {
	Element.prototype.hasPointerCapture = () => false;
}
if (typeof Element.prototype.setPointerCapture === "undefined") {
	Element.prototype.setPointerCapture = () => {};
}
if (typeof Element.prototype.releasePointerCapture === "undefined") {
	Element.prototype.releasePointerCapture = () => {};
}
if (typeof Element.prototype.scrollIntoView === "undefined") {
	Element.prototype.scrollIntoView = () => {};
}

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	updateContextSpy.mockClear();
	harnessMutateSpy.mockClear();
	harnessMutateAsyncSpy.mockClear();
	harnessMutateAsyncSpy.mockResolvedValue(undefined);
	mockContext = { prStatus: true, editor: "system", rerunChecks: false };
	mockHosts = { data: [] };
	for (const k of Object.keys(mockHarnessSettings))
		delete mockHarnessSettings[k];
	mockOperator.managesPairing = true;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	for (const el of Array.from(
		document.body.querySelectorAll(
			'[data-float="dialog"], [data-float="scrim"]',
		),
	))
		el.parentElement?.remove();
});

const mount = () =>
	act(async () => {
		root.render(<PullRequestSettings />);
	});
const byId = <T extends HTMLElement>(id: string) =>
	container.querySelector<T>(`[data-testid="${id}"]`);

describe("PullRequestSettings with no connected git host (PRVIEW 1)", () => {
	it("with useGitHosts() answering no hosts, offers a link to the Git hosts settings tab", async () => {
		mockHosts = { data: [] };
		await mount();
		const links = Array.from(
			container.querySelectorAll<HTMLAnchorElement>("a"),
		);
		const hosts = links.filter((a) =>
			a.getAttribute("href")?.includes("tab=gitHosts"),
		);
		expect(hosts).toHaveLength(1);
		expect(hosts[0]?.getAttribute("href")).toBe("/settings?tab=gitHosts");
	});

	it("while the hosts are still loading, offers no link to Git hosts", async () => {
		mockHosts = { data: undefined };
		await mount();
		expect(container.querySelector('a[href*="tab=gitHosts"]')).toBeNull();
	});
});

describe("PullRequestSettings controls moved from Sources and Permissions (PRVIEW 1)", () => {
	it("Show pull request status is disabled until the setting loads, then saves false when switched off", async () => {
		mockContext = undefined;
		await mount();
		expect(byId<HTMLButtonElement>("sources-pr-status")?.disabled).toBe(true);
		mockContext = { prStatus: true, editor: "system", rerunChecks: false };
		await mount();
		const sw = byId<HTMLButtonElement>("sources-pr-status");
		expect(sw?.getAttribute("aria-checked")).toBe("true");
		await act(async () => sw?.click());
		expect(updateContextSpy).toHaveBeenCalledWith({ prStatus: false });
	});

	it("Re-run checks stays off until the host turns it on, and is disabled while status is off", async () => {
		await mount();
		const sw = byId<HTMLButtonElement>("sources-rerun-checks");
		expect(sw?.getAttribute("aria-checked")).toBe("false");
		await act(async () => sw?.click());
		expect(updateContextSpy).toHaveBeenCalledWith({ rerunChecks: true });
		mockContext = { prStatus: false, editor: "system", rerunChecks: true };
		await mount();
		const off = byId<HTMLButtonElement>("sources-rerun-checks");
		expect(off?.disabled).toBe(true);
		expect(off?.getAttribute("aria-checked")).toBe("true");
	});
});

describe("PullRequestSettings → Unattended GitHub token (#1020, ported from Permissions)", () => {
	it("keeps the GitHub token off by default; turning it on states the risk and saves only after the second confirm", async () => {
		await mount();
		const row = byId("harness-unattended-github-row");
		expect(row?.textContent).toContain("Only threads you start");
		expect(byId("harness-unattended-github-risk")?.textContent).toBe(
			"Risk: a run nobody watches can push and comment as you.",
		);
		const toggle = byId<HTMLButtonElement>("harness-unattended-github");
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		await act(async () => toggle?.click());
		expect(harnessMutateSpy).not.toHaveBeenCalled();
		expect(harnessMutateAsyncSpy).not.toHaveBeenCalled();
		const ok = document.querySelector<HTMLButtonElement>(
			'[data-testid="harness-unattended-github-confirm-ok"]',
		);
		expect(ok?.textContent).toBe("Keep the token");
		await act(async () => ok?.click());
		expect(harnessMutateAsyncSpy).toHaveBeenCalledWith({
			unattendedGithub: true,
		});
	});

	it("is read-only on a paired device and says so on the row", async () => {
		mockHarnessSettings.canEditRuntime = false;
		await mount();
		expect(byId<HTMLButtonElement>("harness-unattended-github")?.disabled).toBe(
			true,
		);
		expect(
			container.querySelector(
				'[data-testid="harness-unattended-github-row"] [data-testid="host-only"]',
			)?.textContent,
		).toBe("Only the computer running PrismaLens can change this.");
	});
});

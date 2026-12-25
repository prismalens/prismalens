// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DangerZoneSettings } from "./DangerZoneSettings";

const h = vi.hoisted(() => ({
	factoryReset: vi.fn(
		(): Promise<{ stillRunning?: string[] }> => Promise.resolve({}),
	),
	refused: vi.fn(),
}));

vi.mock("@/components/settings/AboutSettings", () => ({
	CHANNEL_LABEL: {},
	CommandLine: () => null,
	useAbout: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useResetData: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
	useFactoryReset: () => ({
		mutateAsync: h.factoryReset,
		isPending: false,
		error: null,
	}),
}));
vi.mock("@/components/shared/Confirm", async () => {
	const { createElement: el } = await import("react");
	return {
		Confirm: (p: {
			open: boolean;
			confirmLabel: string;
			description: ReactNode;
			onConfirm: () => unknown;
		}) =>
			p.open
				? el(
						"button",
						{
							type: "button",
							"data-testid": `confirm-${p.confirmLabel}`,
							onClick: () =>
								Promise.resolve(p.onConfirm()).catch((e: Error) =>
									h.refused(e.message),
								),
						},
						p.confirmLabel,
						el("div", { "data-testid": "confirm-says" }, p.description),
					)
				: null,
	};
});
vi.mock("@/components/shared/SettingRow", () => ({
	SettingGroup: ({ children }: { children: ReactNode }) => children,
	SettingRow: ({
		description,
		children,
	}: {
		description: ReactNode;
		children: ReactNode;
	}) => [description, children],
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const realLocation = window.location;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	Object.defineProperty(window, "location", {
		configurable: true,
		value: { href: "http://localhost/settings?tab=danger" },
	});
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	Object.defineProperty(window, "location", {
		configurable: true,
		value: realLocation,
	});
});

describe("what each reset says it deletes", () => {
	const says = async (label: string) => {
		await act(async () => root.render(createElement(DangerZoneSettings)));
		const open = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === label,
		);
		await act(async () => open?.click());
		return Array.from(
			container.querySelectorAll('[data-testid="confirm-says"] :is(p, li)'),
			(e) => e.textContent,
		);
	};

	it("Reset data names threads, and what stays", async () => {
		expect(await says("Reset data")).toEqual([
			"This permanently deletes every thread, the files attached to it and any schedule set inside it.",
			"Projects, other schedules, integrations and settings stay.",
		]);
		expect(container.textContent).toContain(
			"Deletes every thread, with any schedule set inside it; projects, other schedules, integrations and settings stay",
		);
	});

	it("Factory reset names threads, integrations and settings, and what stays", async () => {
		expect(await says("Factory reset")).toEqual([
			"This permanently deletes:",
			"All threads, the files attached to them and any schedule set inside them",
			"All integrations and connections, with any project tied to one",
			"All settings and added agent instances",
			"Other projects, other schedules and paired devices stay.",
		]);
	});
});

describe("Factory reset (#673 w6-32)", () => {
	it("lands on the Inbox, not the removed setup page", async () => {
		await act(async () => root.render(createElement(DangerZoneSettings)));
		const open = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Factory reset",
		);
		await act(async () => open?.click());
		const confirm = container.querySelector(
			'[data-testid="confirm-Factory reset"]',
		) as HTMLButtonElement;
		await act(async () => confirm.click());
		expect(h.factoryReset).toHaveBeenCalledWith({
			confirmation: "FACTORY RESET",
		});
		expect(window.location.href).toBe("/");
		expect(h.refused).not.toHaveBeenCalled();
	});

	it("stays and says so when a preview is still running after it", async () => {
		h.factoryReset.mockResolvedValueOnce({ stillRunning: ["Alpha", "Beta"] });
		await act(async () => root.render(createElement(DangerZoneSettings)));
		const open = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Factory reset",
		);
		await act(async () => open?.click());
		await act(async () =>
			(
				container.querySelector(
					'[data-testid="confirm-Factory reset"]',
				) as HTMLButtonElement
			).click(),
		);
		expect(h.refused.mock.calls).toEqual([
			[
				"Everything is deleted, but part of this is still running: Alpha, Beta. Restart PrismaLens to end it.",
			],
		]);
		expect(window.location.href).toBe("http://localhost/settings?tab=danger");
	});
});

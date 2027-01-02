// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentType, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Route } from "./_authenticated";

const load = vi.hoisted(() => ({ broken: true }));
vi.mock("@/components/settings/PagesColumn", () => ({
	get PagesColumn() {
		if (load.broken) throw new Error("dropped link");
		return () => <nav data-testid="pages-column" />;
	},
}));
vi.mock("@tanstack/react-router", async (real) => ({
	...(await real<object>()),
	useLocation: ({ select }: { select: (l: object) => unknown }) =>
		select({ pathname: "/settings", search: {} }),
	Outlet: () => null,
}));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "phone",
	useMediaQuery: () => false,
}));
vi.mock("@/lib/api/live-refresh", async (real) => ({
	...(await real<object>()),
	useLiveChanges: () => {},
}));
vi.mock("@/lib/lazy", async (real) => ({
	...(await real<object>()),
	useAfterFirstContent: () => false,
}));
vi.mock("@/components/shell/PanelShell", () => ({
	PanelShell: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/terminal/TerminalDock", () => ({
	TerminalDock: () => null,
}));
vi.mock("@/components/run/BrowserGuestLayer", () => ({
	BrowserGuestLayer: () => null,
}));

it("a page list whose code did not load says so, and Retry brings it", async () => {
	const Layout = Route.options.component as ComponentType;
	const { container } = await renderWithApp(<Layout />, {
		api: {
			"operator.whoami": { via: "local", scopes: [], reason: null },
			"settings.harnesses.getSettings": {},
		},
	});
	const q = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	await waitForUi(() =>
		expect(q("pages-column-failed")?.textContent).toBe(
			"This list didn't load.Retry",
		),
	);
	load.broken = false;
	await act(async () =>
		q("pages-column-failed")?.querySelector("button")?.click(),
	);
	await waitForUi(() => expect(q("pages-column")).not.toBeNull());
	expect(q("pages-column-failed")).toBeNull();
});

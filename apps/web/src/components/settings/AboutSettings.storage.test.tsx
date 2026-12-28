// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { orpc } from "@/lib/api/orpc-client";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { AboutSettings } from "./AboutSettings";
import { SettingsFrame } from "./SettingsFrame";

const GB = { bytes: 1_200_000_000, skipped: [] };

/** About inside its real frame, on a real query client and router, for the paired owner. */
async function renderAbout(
	orphans: () => unknown,
	clean: () => unknown = () => ({ bytes: 65, skipped: [] }),
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	queryClient.setQueryData(operatorQueryOptions(queryClient).queryKey, {
		via: "device",
		scopes: ["admin:access"],
	});
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => (
				<SettingsFrame title="About">
					<AboutSettings />
				</SettingsFrame>
			),
		}),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	const app = await renderWithApp(<RouterProvider router={router} />, {
		queryClient,
		api: {
			"previews.list": [],
			"operator.whoami": { via: "device", scopes: ["admin:access"] },
			"settings.harnesses.getSettings": { canEditRuntime: false },
			"settings.about.get": {
				workspaceDir: "/data/workspace",
				version: "0.6.0",
				channel: "npm",
				latestBackup: null,
				update: { available: false, latest: null },
			},
			"runWorkspaces.orphans": orphans,
			"runWorkspaces.clean": clean,
		},
	});
	return app;
}

type App = Awaited<ReturnType<typeof renderAbout>>;

const until = (check: () => void) => waitForUi(check);
const storageRow = (app: App) =>
	app.container.querySelector("#setting-storage");
const preview = (app: App) =>
	Array.from(
		storageRow(app)?.querySelectorAll("*") ?? [],
		(e) => e.textContent ?? "",
	).find((t) => /^(Can be freed:|Checking storage|Could not check)/.test(t));
const status = (app: App) =>
	storageRow(app)?.querySelector('[role="status"]')?.textContent;
const inspections = (app: App) =>
	app.calls.filter((c) => c === "runWorkspaces.orphans").length;
const clickClear = (app: App) =>
	act(async () => {
		const button = app.container.querySelector<HTMLButtonElement>(
			'[data-testid="about-clear-caches"]',
		);
		if (!button) throw new Error("no Clear caches button");
		button.click();
	});

describe("About storage in the Settings frame", () => {
	it("says why the caches were not cleared", async () => {
		vi.stubGlobal("reportError", vi.fn());
		const app = await renderAbout(
			() => GB,
			() => {
				throw new Error("EACCES: permission denied");
			},
		);
		await until(() => expect(preview(app)).toBe("Can be freed: 1.2 GB"));
		await clickClear(app);
		await until(() =>
			expect(status(app)).toBe(
				"Could not clear caches: EACCES: permission denied",
			),
		);
	});

	it("shows the size read after the clean in place of the size read before it", async () => {
		let reads = 0;
		const app = await renderAbout(() =>
			++reads === 1 ? GB : { bytes: 40_000_000, skipped: [] },
		);
		await until(() => expect(preview(app)).toBe("Can be freed: 1.2 GB"));
		await clickClear(app);
		await until(() => expect(preview(app)).toBe("Can be freed: 40 MB"));
		expect(status(app)).toBe("Freed 65 B");
		expect(inspections(app)).toBe(2);
	});

	it("never shows the pre-clean size of a first inspection still unanswered at the click", async () => {
		const first = Promise.withResolvers<unknown>();
		let reads = 0;
		const app = await renderAbout(() =>
			++reads === 1 ? first.promise : { bytes: 40_000_000, skipped: [] },
		);
		await until(() => expect(inspections(app)).toBe(1));
		expect(preview(app)).toBe("Checking storage");
		await clickClear(app);
		const { queryKey } = orpc.runWorkspaces.orphans.queryOptions();
		// The clean has been answered once the preview is marked stale or read again.
		await until(() =>
			expect(
				app.queryClient.getQueryState(queryKey)?.isInvalidated ||
					inspections(app) === 2,
			).toBe(true),
		);
		await act(async () => first.resolve(GB));
		await until(() => expect(status(app)).toBe("Freed 65 B"));
		await until(() => expect(preview(app)).toBe("Can be freed: 40 MB"));
		expect(inspections(app)).toBe(2);
	});

	it("shows no Saved in the frame after a clean", async () => {
		const app = await renderAbout(() => GB);
		const saved = () =>
			app.container.querySelector('[data-testid="settings-saved"]');
		await until(() => expect(preview(app)).toBe("Can be freed: 1.2 GB"));
		expect(saved()?.textContent).toBe("");
		await clickClear(app);
		await until(() => expect(status(app)).toBe("Freed 65 B"));
		expect(saved()?.textContent).toBe("");
	});
});

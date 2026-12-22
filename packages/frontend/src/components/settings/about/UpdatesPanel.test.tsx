// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { About } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateAvailable } from "./UpdatesPanel";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const posted = vi.hoisted(() => ({ install: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => ({ hash: "" }),
	Link: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@/lib/api/orpc-client", async (original) => {
	const actual = await original<typeof import("@/lib/api/orpc-client")>();
	return {
		...actual,
		orpc: new Proxy(actual.orpc, {
			get(target, key, receiver) {
				if (key !== "settings") return Reflect.get(target, key, receiver);
				return new Proxy(target.settings, {
					get(settings, name, settingsReceiver) {
						if (name !== "update")
							return Reflect.get(settings, name, settingsReceiver);
						return new Proxy(settings.update, {
							get(update, prop, updateReceiver) {
								if (prop === "install")
									return {
										mutationOptions: (options: object = {}) => ({
											mutationFn: (input: unknown) => posted.install(input),
											...options,
										}),
									};
								if (prop === "status")
									return {
										queryOptions: () => ({
											queryKey: ["update-status"],
											queryFn: async () => null,
										}),
									};
								return Reflect.get(update, prop, updateReceiver);
							},
						});
					},
				});
			},
		}),
	};
});

vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadFeed: () => ({ data: undefined }),
}));

const LATEST = "0.6.0";

const aboutWith = (install: Record<string, unknown>) =>
	({
		workspaceDir: "/data/workspace",
		version: "0.5.2",
		channel: "standalone",
		latestBackup: null,
		upgradeCommand: "pl upgrade",
		update: {
			available: true,
			latest: LATEST,
			notes: null,
			install,
		},
	}) as unknown as About;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	posted.install.mockReset();
	posted.install.mockResolvedValue({ phase: "downloading", version: LATEST });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

const render = (about: About) =>
	act(async () =>
		root.render(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient() },
				createElement(UpdateAvailable, { about, liveRuns: 0 }),
			),
		),
	);
const byId = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
	act(async () => {
		byId(id)?.click();
	});

describe("UpdateAvailable with turns running", () => {
	it("opens the choice on Install, naming how many turns stop, and posts nothing yet", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		expect(byId("about-install-choice")).toBeNull();
		await click("about-install");
		expect(byId("about-install-choice")?.textContent).toContain(
			"Stop the running turns and install?",
		);
		expect(byId("about-install-choice")?.textContent).toContain(
			"2 turns are running. Installing now stops them; each continues once after the restart.",
		);
		expect(byId("about-install-choice-ok")?.textContent).toBe(
			"Stop them and install",
		);
		expect(byId("about-install-choice-second")?.textContent).toBe(
			"Install when idle",
		);
		expect(posted.install).not.toHaveBeenCalled();
	});

	it("says 1 turn is running in the singular", async () => {
		await render(aboutWith({ available: true, liveTurns: 1 }));
		await click("about-install");
		expect(byId("about-install-choice")?.textContent).toContain(
			"1 turn is running. Installing now stops them; each continues once after the restart.",
		);
	});

	it("Stop them and install posts whenBusy stop", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		await click("about-install");
		await click("about-install-choice-ok");
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({
			version: LATEST,
			whenBusy: "stop",
		});
	});

	it("Install when idle posts whenBusy idle", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		await click("about-install");
		await click("about-install-choice-second");
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({
			version: LATEST,
			whenBusy: "idle",
		});
	});
});

describe("UpdateAvailable with nothing running", () => {
	it("installs directly with no whenBusy and opens no choice", async () => {
		await render(aboutWith({ available: true }));
		await click("about-install");
		expect(byId("about-install-choice")).toBeNull();
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({ version: LATEST });
	});
});

describe("UpdateAvailable waiting for idle", () => {
	it("says it installs when the running turns end once the hold names the offered version", async () => {
		await render(aboutWith({ available: true, liveTurns: 2, idleFor: LATEST }));
		expect(byId("about-install-idle")?.textContent).toBe(
			"Installs when the running turns end",
		);
	});

	it("shows no waiting line when the hold names another version", async () => {
		await render(
			aboutWith({ available: true, liveTurns: 2, idleFor: "0.5.9" }),
		);
		expect(byId("about-install-idle")).toBeNull();
	});
});

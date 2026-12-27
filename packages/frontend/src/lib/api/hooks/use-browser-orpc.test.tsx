// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { feedbackScreen } from "@/test/feedback-screen";
import { waitForUi } from "@/test/wait-for-ui";
import {
	useBrowserActions,
	useUpdateBrowserSettings,
} from "./use-browser-orpc";

const h = vi.hoisted(() => ({
	open: vi.fn(),
	navigate: vi.fn(),
	control: vi.fn(),
	close: vi.fn(),
	setSettings: vi.fn(),
}));
vi.mock("../live-refresh", () => ({ useLiveRefreshInterval: () => false }));
vi.mock("../orpc-client", () => ({
	client: { browser: h },
	orpc: {
		browser: {
			status: { key: () => ["status"] },
			getSettings: { queryKey: () => ["settings"] },
		},
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let api: {
	actions: ReturnType<typeof useBrowserActions>;
	settings: ReturnType<typeof useUpdateBrowserSettings>;
};
let unmount: () => void;
let screen: ReturnType<typeof feedbackScreen>;

function Probe() {
	api = {
		actions: useBrowserActions("th-1"),
		settings: useUpdateBrowserSettings(),
	};
	return null;
}

beforeEach(async () => {
	screen = feedbackScreen();
	const root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<Probe />
			</QueryClientProvider>,
		),
	);
	unmount = () => root.unmount();
});
afterEach(async () => {
	await act(async () => unmount());
	vi.resetAllMocks();
});

it.each([
	{
		act: "open",
		server: h.open,
		run: () => api.actions.open.mutate("mailto:a@example.com"),
		title: "Could not open the page",
	},
	{
		act: "navigate",
		server: h.navigate,
		run: () => api.actions.navigate.mutate({ tab: "t1", to: "reload" }),
		title: "Could not open the page",
	},
	{
		act: "control",
		server: h.control,
		run: () => api.actions.control.mutate({ tab: "t1", to: "agent" }),
		title: "Could not change who has control",
	},
	{
		act: "close",
		server: h.close,
		run: () => api.actions.close.mutate("t1"),
		title: "Could not close the tab",
	},
	{
		act: "settings save",
		server: h.setSettings,
		run: () => api.settings.mutate({ agentBrowser: false }),
		title: "Could not save the setting",
	},
])(
	"says $title with the server's sentence when $act is rejected, and clears it when $act succeeds",
	async ({ server, run, title }) => {
		server.mockRejectedValue(new Error("The server said why."));
		await act(async () => run());
		const said = `${title}: The server said why.`;
		await waitForUi(() => expect(screen.standing()).toBe(said));
		server.mockResolvedValue({});
		await act(async () => run());
		await waitForUi(() => expect(screen.standing()).toBeNull());
	},
);

it.each([
	{
		what: "another tab's reload",
		server: h.navigate,
		fail: () => api.actions.navigate.mutateAsync({ tab: "a", to: "reload" }),
		other: () => api.actions.navigate.mutateAsync({ tab: "b", to: "reload" }),
	},
	{
		what: "a reload after an address that did not open",
		server: h.navigate,
		fail: () =>
			api.actions.navigate.mutateAsync({
				tab: "a",
				to: "mailto:a@example.com",
			}),
		other: () => api.actions.navigate.mutateAsync({ tab: "a", to: "reload" }),
	},
	{
		what: "another tab's control",
		server: h.control,
		fail: () => api.actions.control.mutateAsync({ tab: "a", to: "agent" }),
		other: () => api.actions.control.mutateAsync({ tab: "b", to: "agent" }),
	},
	{
		what: "another tab's close",
		server: h.close,
		fail: () => api.actions.close.mutateAsync("a"),
		other: () => api.actions.close.mutateAsync("b"),
	},
	{
		what: "another setting's save",
		server: h.setSettings,
		fail: () => api.settings.mutateAsync({ agentBrowser: false }),
		other: () => api.settings.mutateAsync({ links: "thread" }),
	},
])("keeps a failure through $what", async ({ server, fail, other }) => {
	server.mockRejectedValueOnce(new Error("No."));
	await act(async () => void (await fail().catch(() => {})));
	const said = screen.shown();
	expect(said?.split(": ")[1]).toBe("No.");
	server.mockResolvedValue({});
	await act(async () => void (await other()));
	expect(screen.standing()).toBe(said);
});

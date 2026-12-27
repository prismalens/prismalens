// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BrowserStatus } from "@prismalens/wire";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";
import { BrowserMark } from "./BrowserMark";
import { onBrowserPick } from "./panel/thread-browser";

const host = new QueryClient();

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ data: undefined as BrowserStatus | undefined }));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-browser-orpc", () => ({
	useBrowserStatus: () => ({ data: h.data }),
	useBrowserSettings: () => ({}),
}));
vi.mock("./panel/panel-links", () => ({ hasDesktopBrowser: () => false }));

const status = (over: Partial<BrowserStatus> = {}): BrowserStatus => ({
	engine: "running",
	engineName: "Chromium",
	canDrive: true,
	tabs: [],
	agentTab: "t1",
	agentOpen: true,
	...over,
});

let container: HTMLDivElement;
let root: Root;
let picked: string[];
let unsubscribe: () => void;
const onShow = vi.fn();

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	const page = createRoot(container);
	root = {
		render: (ui) =>
			page.render(
				createElement(QueryClientProvider, { client: host }, ui),
			),
		unmount: () => page.unmount(),
	};
	picked = [];
	unsubscribe = onBrowserPick(host, "th-1", (tab) => picked.push(tab));
	onShow.mockClear();
	h.data = undefined;
});

afterEach(async () => {
	await act(async () => root.unmount());
	unsubscribe();
	container.remove();
	vi.unstubAllGlobals();
});

const render = async (data: BrowserStatus | undefined, shown = false) => {
	h.data = data;
	await act(async () => {
		root.render(
			<BrowserMark
				threadId="th-1"
				shown={shown}
				phone={false}
				onShow={onShow}
			/>,
		);
	});
};
const mark = () =>
	container.querySelector<HTMLElement>('[data-testid="browser-mark"]');

it("shows the mark when the agent has a tab open and the panel is not on the browser", async () => {
	await render(status());
	expect(mark()?.textContent).toBe("Show browser");
	await render(status(), true);
	expect(mark()).toBeNull();
	await render(status({ agentOpen: false }));
	expect(mark()).toBeNull();
});

it("picks the agent's tab and calls onShow on one click", async () => {
	await render(status({ agentTab: "t2" }));
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: [],
		shows: 0,
	});
	await act(async () => mark()?.click());
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: ["t2"],
		shows: 1,
	});
});

it("opens nothing for a serial present on the first read, then opens once when it grows", async () => {
	await render(undefined);
	await render(status({ show: { tab: "t1", serial: 3 } }));
	await render(status({ show: { tab: "t1", serial: 3 } }));
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: [],
		shows: 0,
	});
	await render(status({ show: { tab: "t2", serial: 4 } }));
	await render(status({ show: { tab: "t2", serial: 4 } }));
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: ["t2"],
		shows: 1,
	});
});

it("opens the first ask made after a read that had none", async () => {
	await render(status());
	await render(status({ show: { tab: "t2", serial: 1 } }));
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: ["t2"],
		shows: 1,
	});
});

it("names the button starting with its visible words", async () => {
	await render(status());
	expect({
		words: mark()?.textContent,
		name: mark()?.getAttribute("aria-label"),
	}).toEqual({
		words: "Show browser",
		name: "Show browser: agent has a browser tab open",
	});
});

it("gives a device that cannot drive a button that says the tab is on the host and shows nothing", async () => {
	await render(status({ canDrive: false }));
	const button = mark();
	expect({
		tag: button?.tagName,
		name: button?.getAttribute("aria-label"),
	}).toEqual({
		tag: "BUTTON",
		name: "Agent has a browser tab open on the host",
	});
	await act(async () => button?.click());
	const words =
		"Agent has a browser tab open on the host. Its pages show only there.";
	await waitForUi(() =>
		expect(
			[...document.querySelectorAll("p")].map((p) => p.textContent),
		).toEqual([words]),
	);
	expect({ picked, shows: onShow.mock.calls.length }).toEqual({
		picked: [],
		shows: 0,
	});
});

it.each([
	{ width: 1023, shows: 0 },
	{ width: 1024, shows: 1 },
])(
	"picks the asked tab in a $width px window and calls onShow $shows times",
	async ({ width, shows }) => {
		vi.stubGlobal("matchMedia", (query: string) => ({
			matches: query === "(min-width: 1024px)" && width >= 1024,
			media: query,
			addEventListener: () => {},
			removeEventListener: () => {},
		}));
		await render(status());
		await render(status({ show: { tab: "t2", serial: 1 } }));
		expect({ picked, shows: onShow.mock.calls.length }).toEqual({
			picked: ["t2"],
			shows,
		});
		expect(mark()?.textContent).toBe("Show browser");
	},
);

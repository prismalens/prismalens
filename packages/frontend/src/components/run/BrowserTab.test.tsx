// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunLink } from "@/lib/run-links";
import { BrowserTab, ThreadBrowser } from "./BrowserTab";

const browserStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/hooks/use-browser-orpc", () => ({
	useBrowserStatus: browserStatus,
}));

vi.mock("@/components/thread/panel/HostBrowserPane", () => ({
	HostBrowserPane: ({ threadId }: { threadId: string }) => (
		<div data-testid="host-browser-pane" data-thread-id={threadId} />
	),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeBrowserState {
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
	loading: boolean;
	refused: string | null;
	popup: string | null;
	login: boolean;
	temporary: "locked" | "unavailable" | null;
	focused: boolean;
}

function makeState(
	overrides: Partial<FakeBrowserState> = {},
): FakeBrowserState {
	return {
		url: "https://example.com/",
		title: "Example",
		canGoBack: false,
		canGoForward: false,
		loading: false,
		refused: null,
		popup: null,
		login: false,
		temporary: null,
		focused: false,
		...overrides,
	};
}

function makeFakeBrowser() {
	let stateListener: ((state: FakeBrowserState | null) => void) | null = null;
	const open = vi.fn();
	const go = vi.fn();
	const browser = {
		open,
		go,
		onState: vi.fn((listener: (state: FakeBrowserState | null) => void) => {
			stateListener = listener;
			return () => {
				if (stateListener === listener) stateListener = null;
			};
		}),
		owner: vi.fn(),
		onGuest: vi.fn(() => () => {}),
		onLeave: vi.fn(() => () => {}),
		onPress: vi.fn(() => () => {}),
	};
	return {
		browser,
		open,
		go,
		emitState: (state: FakeBrowserState | null) => {
			stateListener?.(state);
		},
	};
}

const sampleLinks: RunLink[] = [
	{ label: "Grafana", url: "https://grafana.internal/d/1" },
];

let container: HTMLDivElement;
let root: Root;
let originalBridge: Window["prismalensDesktop"];

beforeEach(() => {
	originalBridge = window.prismalensDesktop;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
	if (originalBridge === undefined) {
		delete window.prismalensDesktop;
	} else {
		window.prismalensDesktop = originalBridge;
	}
});

describe("BrowserTab", () => {
	it("waits for the host engine before presenting the desktop address field", async () => {
		const fake = makeFakeBrowser();
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
			browser: fake.browser as never,
		};
		browserStatus.mockReturnValue({ isPending: true });
		await act(async () => root.render(<ThreadBrowser threadId="run-1" />));
		expect(
			container.querySelector('[data-testid="host-browser-pane"]'),
		).toBeNull();
		expect(container.querySelector("input")).toBeNull();
		expect(
			container.querySelector('[role="status"]')?.getAttribute("aria-label"),
		).toBe("Loading");

		browserStatus.mockReturnValue({
			isPending: false,
			data: { engine: "missing" },
		});
		await act(async () => root.render(<ThreadBrowser threadId="run-1" />));
		expect(
			container
				.querySelector('[data-testid="browser-address"]')
				?.getAttribute("aria-label"),
		).toBe("Address");
		expect(fake.go).toHaveBeenCalledWith("state");
	});

	it("shows external links in a plain web browser without a desktop bridge", async () => {
		delete window.prismalensDesktop;
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-1" />),
		);
		expect(container.textContent).toContain("Pages open in your browser");
		const anchor = container.querySelector<HTMLAnchorElement>(
			'a[href="https://grafana.internal/d/1"]',
		);
		expect(anchor?.getAttribute("target")).toBe("_blank");
	});

	it("renders HostBrowserPane with threadId=runId in a connected window (no browser bridge)", async () => {
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
		};
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-42" />),
		);
		const pane = container.querySelector('[data-testid="host-browser-pane"]');
		expect(pane?.getAttribute("data-thread-id")).toBe("run-42");
	});

	it.each(["owner", "onGuest", "onPress", "onLeave"] as const)(
		"renders HostBrowserPane with threadId=runId when the bridge lacks %s while the rest exist",
		async (missing) => {
			const fake = makeFakeBrowser();
			const partial: Record<string, unknown> = { ...fake.browser };
			delete partial[missing];
			window.prismalensDesktop = {
				platform: "win32",
				setTheme: vi.fn(),
				browser: partial as never,
			};
			await act(async () =>
				root.render(<BrowserTab links={sampleLinks} runId="run-77" />),
			);
			const pane = container.querySelector('[data-testid="host-browser-pane"]');
			expect(pane?.getAttribute("data-thread-id")).toBe("run-77");
			expect(container.querySelector('[data-testid="browser-address"]')).toBe(
				null,
			);
			expect(fake.go).not.toHaveBeenCalled();
		},
	);

	it("shows persistent, locked, unavailable, and focused copy based on state", async () => {
		const fake = makeFakeBrowser();
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
			browser: fake.browser as never,
		};
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-1" />),
		);
		expect(fake.go).toHaveBeenCalledWith("state");

		await act(async () =>
			fake.emitState(makeState({ temporary: null, focused: false })),
		);
		expect(container.textContent).toContain(
			"Separate from PrismaLens. Sign-ins are kept on this computer.",
		);

		await act(async () =>
			fake.emitState(makeState({ temporary: "locked", focused: false })),
		);
		expect(container.textContent).toContain(
			"Profile in use elsewhere. Sign-ins here won't be kept after you quit.",
		);

		await act(async () =>
			fake.emitState(makeState({ temporary: "unavailable", focused: false })),
		);
		expect(container.textContent).toContain(
			"Browser profile unavailable. Sign-ins here won't be kept after you quit.",
		);

		await act(async () =>
			fake.emitState(makeState({ temporary: null, focused: true })),
		);
		expect(container.textContent).toContain(
			"Your keys go to the page. Press Escape twice to leave.",
		);
	});

	it("submits the address bar and opens run links via browser.open", async () => {
		const fake = makeFakeBrowser();
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
			browser: fake.browser as never,
		};
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-1" />),
		);

		const openLinkBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("Open here"),
		);
		await act(async () => openLinkBtn?.click());
		expect(fake.open).toHaveBeenCalledWith("https://grafana.internal/d/1");

		const input = container.querySelector<HTMLInputElement>(
			'[data-testid="browser-address"]',
		);
		const form = input?.closest("form");
		expect(input).not.toBeNull();
		await act(async () => {
			if (!input) return;
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, "  https://example.com/login  ");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});
		expect(fake.open).toHaveBeenCalledWith("https://example.com/login");
	});

	it("shows a refusal notice and offers blocked popups via browser.open", async () => {
		const fake = makeFakeBrowser();
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
			browser: fake.browser as never,
		};
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-1" />),
		);

		await act(async () =>
			fake.emitState(
				makeState({
					url: "about:blank",
					refused: "file:///etc/passwd",
					popup: "https://example.com/oauth",
				}),
			),
		);
		expect(container.textContent).toContain(
			"Not opened: file:///etc/passwd. PrismaLens opens only http and https pages here.",
		);
		const popup = container.querySelector('[data-testid="browser-popup"]');
		expect(popup?.textContent).toContain(
			"Blocked a new window: https://example.com/oauth",
		);
		const openPopupBtn = popup?.querySelector("button");
		await act(async () => openPopupBtn?.click());
		expect(fake.open).toHaveBeenCalledWith("https://example.com/oauth");
	});

	it.each([
		["Back", "back"],
		["Forward", "forward"],
		["Reload", "reload"],
		["Open in your browser", "external"],
	] as const)("sends %s to browser.go as %s", async (label, action) => {
		const fake = makeFakeBrowser();
		window.prismalensDesktop = {
			platform: "win32",
			setTheme: vi.fn(),
			browser: fake.browser as never,
		};
		await act(async () =>
			root.render(<BrowserTab links={sampleLinks} runId="run-1" />),
		);
		await act(async () =>
			fake.emitState(makeState({ canGoBack: true, canGoForward: true })),
		);

		fake.go.mockClear();
		const btn = container.querySelector<HTMLButtonElement>(
			`button[aria-label="${label}"]`,
		);
		await act(async () => btn?.click());
		expect(fake.go.mock.calls).toEqual([[action]]);
	});
});

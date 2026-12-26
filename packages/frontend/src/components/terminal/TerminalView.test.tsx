// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalStore } from "@/lib/terminal/store";
import { TerminalView } from "./TerminalView";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const terminalCtor = vi.hoisted(() => vi.fn());
const ticketMock = vi.hoisted(() => vi.fn());

vi.mock("@xterm/xterm", () => ({
	Terminal: class MockTerminal {
		cols = 80;
		rows = 24;
		unicode = { activeVersion: "" };
		options = { theme: {} };
		constructor(opts: unknown) {
			terminalCtor(opts);
		}
		loadAddon() {}
		open() {}
		focus() {}
		onData() {
			return { dispose() {} };
		}
		onResize() {
			return { dispose() {} };
		}
		write(_bytes: unknown, cb?: () => void) {
			cb?.();
		}
		dispose() {}
	},
}));

vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class MockFitAddon {
		fit() {}
	},
}));

vi.mock("@xterm/addon-unicode-graphemes", () => ({
	UnicodeGraphemesAddon: class MockUnicodeGraphemesAddon {},
}));

vi.mock("@xterm/addon-web-links", () => ({
	WebLinksAddon: class MockWebLinksAddon {},
}));

vi.mock("@xterm/addon-webgl", () => ({
	WebglAddon: class MockWebglAddon {
		onContextLoss() {}
		dispose() {}
	},
}));

vi.mock("@/lib/api/orpc-client", () => ({
	client: {
		terminal: {
			ticket: ticketMock,
		},
	},
}));

describe("TerminalView font wait", () => {
	let container: HTMLDivElement;
	let root: Root;
	let realFonts: PropertyDescriptor | undefined;
	let realWebSocket: typeof globalThis.WebSocket;
	let realResizeObserver: typeof globalThis.ResizeObserver;

	beforeEach(() => {
		terminalCtor.mockClear();
		ticketMock.mockReset();
		ticketMock.mockResolvedValue({ ticket: "ticket-1" });
		realFonts = Object.getOwnPropertyDescriptor(document, "fonts");
		Object.defineProperty(document, "fonts", {
			configurable: true,
			value: {
				load: vi.fn(() => new Promise(() => {})),
			},
		});
		realWebSocket = globalThis.WebSocket;
		globalThis.WebSocket = class MockWebSocket {
			static OPEN = 1;
			readyState = 0;
			binaryType = "arraybuffer";
			onmessage: ((event: MessageEvent) => void) | null = null;
			onclose: (() => void) | null = null;
			send() {}
			close() {}
		} as unknown as typeof WebSocket;
		realResizeObserver = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class MockResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		vi.useRealTimers();
		await act(async () => root.unmount());
		container.remove();
		if (realFonts) Object.defineProperty(document, "fonts", realFonts);
		else Reflect.deleteProperty(document, "fonts");
		globalThis.WebSocket = realWebSocket;
		globalThis.ResizeObserver = realResizeObserver;
	});

	it("bounds the font wait to 3000 ms before constructing Terminal and requesting a ticket", async () => {
		vi.useFakeTimers();

		await act(async () => {
			root.render(<TerminalView tabId={1} active />);
		});

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2999);
		});
		expect(terminalCtor).not.toHaveBeenCalled();
		expect(ticketMock).not.toHaveBeenCalled();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1);
		});
		expect(terminalCtor).toHaveBeenCalledTimes(1);
		expect(ticketMock).toHaveBeenCalledTimes(1);
	});
});

describe("the script a terminal's socket names", () => {
	let container: HTMLDivElement;
	let root: Root;
	let urls: URL[];
	let realFonts: PropertyDescriptor | undefined;

	beforeEach(() => {
		urls = [];
		ticketMock.mockReset();
		ticketMock.mockResolvedValue({ ticket: "ticket-1" });
		realFonts = Object.getOwnPropertyDescriptor(document, "fonts");
		Object.defineProperty(document, "fonts", {
			configurable: true,
			value: { load: vi.fn(async () => []) },
		});
		vi.stubGlobal(
			"WebSocket",
			class {
				static OPEN = 1;
				readyState = 0;
				constructor(url: string) {
					urls.push(new URL(url));
				}
				send() {}
				close() {}
			},
		);
		vi.stubGlobal(
			"ResizeObserver",
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		for (const t of terminalStore.get().tabs) terminalStore.closeTab(t.id);
		vi.unstubAllGlobals();
		if (realFonts) Object.defineProperty(document, "fonts", realFonts);
		else Reflect.deleteProperty(document, "fonts");
	});

	it.each([
		["a saved script by its id", "s-1", "s-1"],
		["a declared script as 1", undefined, "1"],
		["no script for a plain shell", null, null],
	])("names %s", async (_name, id, named) => {
		if (id === null) terminalStore.newTab();
		else terminalStore.runScript("t1:dev", "dev", "pnpm dev", id);
		const tab = terminalStore.get().tabs.at(-1)?.id ?? 0;
		await act(async () => root.render(<TerminalView tabId={tab} active />));
		await vi.waitFor(() => expect(urls).toHaveLength(1));
		expect(urls[0]?.searchParams.get("script")).toBe(named);
	});
});

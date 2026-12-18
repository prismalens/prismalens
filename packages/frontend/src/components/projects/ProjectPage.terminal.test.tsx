// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPanel } from "@/components/terminal/TerminalPanel";
import { ProjectPage } from "./ProjectPage";

const urls = vi.hoisted(() => [] as string[]);

vi.mock("@xterm/xterm", () => ({
	Terminal: class MockTerminal {
		cols = 80;
		rows = 24;
		unicode = { activeVersion: "" };
		options = { theme: {} };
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
	FitAddon: class {
		fit() {}
	},
}));
vi.mock("@xterm/addon-unicode-graphemes", () => ({
	UnicodeGraphemesAddon: class {},
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
	WebglAddon: class {
		onContextLoss() {}
		dispose() {}
	},
}));
vi.mock("@/lib/api/orpc-client", () => ({
	client: { terminal: { ticket: async () => ({ ticket: "t-1" }) } },
	orpc: {},
}));
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalCheck: () => ({
		availability: { available: true },
		failed: false,
		retry: vi.fn(),
	}),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useGitAccess: () => ({ isPending: true }),
	useRepository: () => ({
		data: undefined,
		isLoading: true,
		error: null,
		refetch: vi.fn(),
	}),
	useRunBase: () => ({ data: undefined, isPending: true, isLoading: true }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadAskState: () => ({ statusFor: (_id: string, i: unknown) => i }),
	useThreads: () => ({ data: { data: [] }, isLoading: false, error: null }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ data: undefined }),
}));
vi.mock("@/hooks/use-page-title", () => ({ usePageTitle: vi.fn() }));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useMutation: () => ({ mutate: vi.fn(), isPending: false }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
	useNavigate: () => () => {},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let realWebSocket: typeof globalThis.WebSocket;
let realResizeObserver: typeof globalThis.ResizeObserver;
beforeEach(() => {
	urls.length = 0;
	realWebSocket = globalThis.WebSocket;
	globalThis.WebSocket = class FakeWebSocket {
		static OPEN = 1;
		readyState = 0;
		binaryType = "arraybuffer";
		constructor(url: string) {
			urls.push(url);
		}
		send() {}
		close() {}
	} as unknown as typeof WebSocket;
	realResizeObserver = globalThis.ResizeObserver;
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	globalThis.WebSocket = realWebSocket;
	globalThis.ResizeObserver = realResizeObserver;
});

describe("a terminal opened while a project page loads", () => {
	it("starts its shell in that project", async () => {
		await act(async () =>
			root.render(
				<>
					<ProjectPage id="proj-42" />
					<TerminalPanel open />
				</>,
			),
		);
		await vi.waitFor(() => expect(urls).toHaveLength(1));
		expect(new URL(urls[0]).searchParams.get("project")).toBe("proj-42");
	});
});

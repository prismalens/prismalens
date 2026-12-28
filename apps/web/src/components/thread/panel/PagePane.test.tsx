// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Artifact, CanonicalEvent } from "@prismalens/wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PagePane, rememberPageOpener } from "./PagePane";

const eventFull = vi.fn();
const host = {
	orpc: {
		threadRuns: {
			eventFull: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["eventFull", input],
					queryFn: () => eventFull(input),
				}),
			},
		},
	},
};
vi.mock("@/lib/host/session", () => ({ useHost: () => host }));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const THREAD = "00000000-0000-4000-8000-0000000000aa";
const page = (id: string, title: string): Artifact => ({
	id,
	title,
	html: `<h1>${title}</h1>`,
	at: "2026-12-01T10:00:00.000Z",
});
const published = (seq: number, a: Artifact): CanonicalEvent => ({
	kind: "artifact_published",
	runId: "00000000-0000-4000-8000-000000000001",
	branchId: "run",
	path: [],
	seq,
	label: null,
	ts: "2026-12-01T10:00:00.000Z",
	artifact: a,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	eventFull.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("dark");
});

const mount = async (o: {
	pageKey: string;
	events: CanonicalEvent[];
	gen?: number;
	onClose?: () => void;
}) => {
	const client = new QueryClient();
	await act(async () =>
		root.render(
			<QueryClientProvider client={client}>
				<PagePane
					threadId={THREAD}
					pageKey={o.pageKey}
					events={o.events}
					gen={o.gen}
					onClose={o.onClose ?? (() => {})}
				/>
			</QueryClientProvider>,
		),
	);
	// Let a history read settle.
	await act(async () => new Promise((r) => setTimeout(r, 0)));
};

const text = (id: string) =>
	container.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

describe("PagePane", () => {
	it("opens the page at its own seq when a later run reused its id", async () => {
		await mount({
			pageKey: "run:3",
			events: [
				published(3, page("a1", "Pool timeline")),
				published(9, page("a1", "Error budget")),
			],
			gen: 1,
		});
		expect(text("page-pane-title")).toBe("Pool timeline");
		const frame = container.querySelector<HTMLIFrameElement>(
			'[data-testid="page-pane-frame"]',
		);
		expect(frame?.getAttribute("sandbox")).toBe("");
		expect(frame?.getAttribute("srcdoc")).toContain("<h1>Pool timeline</h1>");
		expect(eventFull).not.toHaveBeenCalled();
	});

	it("gives a page with no dark side the light scheme in the dark theme", async () => {
		document.documentElement.classList.add("dark");
		await mount({
			pageKey: "run:3",
			events: [published(3, page("a1", "Pool timeline"))],
			gen: 1,
		});
		const frame = container.querySelector<HTMLIFrameElement>(
			'[data-testid="page-pane-frame"]',
		);
		expect(frame?.style.colorScheme).toBe("light");
	});

	it("reads a page outside the loaded window from history", async () => {
		eventFull.mockResolvedValue({
			gen: 4,
			event: published(2, page("a1", "Older chart")),
		});
		await mount({ pageKey: "run:2", events: [], gen: 4 });
		expect(eventFull).toHaveBeenCalledExactlyOnceWith({
			id: THREAD,
			gen: 4,
			key: "run:2",
		});
		expect(text("page-pane-title")).toBe("Older chart");
	});

	it("says the page is gone, never a newer one, when history has no such page", async () => {
		eventFull.mockRejectedValue(
			Object.assign(new Error("No event run:5"), { code: "NOT_FOUND" }),
		);
		await mount({
			pageKey: "run:5",
			events: [published(9, page("a1", "Error budget"))],
			gen: 1,
		});
		expect(text("page-pane-gone")).toBe(
			"This page is no longer in this thread.",
		);
		expect(text("page-pane-title")).toBeNull();
	});

	it("says the page is gone when its key names an event that is not a page", async () => {
		eventFull.mockResolvedValue({
			gen: 1,
			event: {
				kind: "agent_step",
				runId: "00000000-0000-4000-8000-000000000001",
				branchId: "run",
				path: [],
				seq: 4,
				label: null,
				ts: "2026-12-01T10:00:00.000Z",
				text: "hi",
				toolCalls: [],
			},
		});
		await mount({ pageKey: "run:4", events: [], gen: 1 });
		expect(text("page-pane-gone")).toBe(
			"This page is no longer in this thread.",
		);
	});

	it("closes on Escape and gives focus back to the button that opened it", async () => {
		const opener = document.createElement("button");
		document.body.appendChild(opener);
		rememberPageOpener(opener);
		const onClose = vi.fn();
		await mount({
			pageKey: "run:3",
			events: [published(3, page("a1", "Pool timeline"))],
			gen: 1,
			onClose,
		});
		const close = container.querySelector<HTMLButtonElement>(
			'[data-testid="page-pane-close"]',
		);
		expect(document.activeElement).toBe(close);
		await act(async () =>
			close?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			),
		);
		expect(onClose).toHaveBeenCalledOnce();
		expect(document.activeElement).toBe(opener);
	});
});

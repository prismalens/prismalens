// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FoldedTurn } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TranscriptItem } from "@/lib/investigation-events";
import { Transcript } from "./Transcript";
import type { TranscriptWindow } from "./WindowedTranscript";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: ReactNode; to: string }) => (
		<a href={to}>{children}</a>
	),
}));
// A probe list that draws every row: there is no viewport to window here.
vi.mock("virtua", async () => {
	const { forwardRef, useImperativeHandle } = await import("react");
	return {
		Virtualizer: forwardRef(function VirtualizerProbe(
			{ children }: { children: ReactNode },
			ref,
		) {
			useImperativeHandle(ref, () => ({
				scrollToIndex: () => {},
				findItemIndex: () => 0,
				getItemOffset: () => 0,
				getItemSize: () => 40,
				scrollOffset: 0,
				viewportSize: 800,
			}));
			return <ol>{children}</ol>;
		}),
	};
});

const items: TranscriptItem[] = [
	{
		kind: "operator",
		key: "main-1",
		text: "Check the queue",
		at: "2026-01-05T10:00:00.000Z",
		state: "delivered" as never,
		mode: "queue",
		attachments: [],
	},
	{ kind: "prose", key: "main-9", text: "The queue is fine." },
];

const folded: FoldedTurn = {
	turnKey: "main:1",
	steps: 2,
	failed: 0,
	seconds: 12,
	hidden: 4,
};

const windowWith = (onUnfold: (key: string) => Promise<void>) =>
	({
		hasBefore: false,
		hasAfter: false,
		edges: { before: "idle", after: "idle" },
		onBefore: () => {},
		onAfter: () => {},
		folded: new Map([["main:1", folded]]),
		onUnfold,
		target: null,
		messages: 1,
		onToTail: () => {},
		connection: "idle",
		unsaved: 0,
		lost: 0,
	}) satisfies TranscriptWindow;

let host: HTMLDivElement;
let root: Root;
const mount = () => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
};
const unmount = () => {
	act(() => root.unmount());
	host.remove();
};
beforeEach(mount);
afterEach(unmount);

const draw = (runId: string, onUnfold: (key: string) => Promise<void>) =>
	act(async () => {
		root.render(
			<TooltipProvider>
				<Transcript
					items={items}
					agent="Claude Code"
					runId={runId}
					window={windowWith(onUnfold)}
				/>
			</TooltipProvider>,
		);
	});

const row = () => {
	const el = host.querySelector<HTMLButtonElement>(
		'[data-testid="turn-fold-remote"]',
	);
	if (!el) throw new Error("The folded turn's row did not render");
	return el;
};
const press = () => act(async () => row().click());

function held() {
	let resolve = () => {};
	let reject = (_e: Error) => {};
	const promise = new Promise<void>((ok, no) => {
		resolve = ok;
		reject = no;
	});
	return { promise, resolve, reject };
}

describe("a turn the server sent folded", () => {
	it("asks for the turn once by its key and is busy while it loads", async () => {
		const read = held();
		const onUnfold = vi.fn((_key: string) => read.promise);
		await draw("thread-a", onUnfold);
		expect(onUnfold).toHaveBeenCalledTimes(0);
		expect(row().getAttribute("aria-busy")).toBe("false");

		await press();
		expect(onUnfold.mock.calls).toEqual([["main:1"]]);
		expect(row().getAttribute("aria-busy")).toBe("true");
		await press();
		await draw("thread-a", onUnfold);
		expect(onUnfold.mock.calls).toEqual([["main:1"]]);

		await act(async () => read.resolve());
		expect(row().getAttribute("aria-busy")).toBe("false");
	});

	it("closes again saying it couldn't load, and can be pressed again", async () => {
		const reads = [held(), held()];
		let n = 0;
		const onUnfold = vi.fn((_key: string) => {
			const read = reads[n++];
			if (!read) throw new Error("Read more often than pressed");
			return read.promise;
		});
		await draw("thread-b", onUnfold);
		await press();
		await act(async () => reads[0]?.reject(new Error("offline")));
		expect(row().textContent).toContain("Couldn't load. Retry");
		expect(row().getAttribute("aria-expanded")).toBe("false");
		expect(row().getAttribute("aria-busy")).toBe("false");
		expect(onUnfold).toHaveBeenCalledTimes(1);

		await press();
		expect(onUnfold.mock.calls).toEqual([["main:1"], ["main:1"]]);
		expect(row().getAttribute("aria-busy")).toBe("true");
		expect(row().textContent).not.toContain("Couldn't load");
		await act(async () => reads[1]?.resolve());
	});

	it("reads a turn left open again by itself on coming back to the thread", async () => {
		const first = vi.fn(async (_key: string) => {});
		await draw("thread-c", first);
		await press();
		expect(first.mock.calls).toEqual([["main:1"]]);
		unmount();
		mount();

		const again = vi.fn(async (_key: string) => {});
		await draw("thread-c", again);
		expect(again.mock.calls).toEqual([["main:1"]]);

		unmount();
		mount();
		const other = vi.fn(async (_key: string) => {});
		await draw("thread-d", other);
		unmount();
		mount();
		await draw("thread-d", other);
		expect(other).toHaveBeenCalledTimes(0);
	});
});

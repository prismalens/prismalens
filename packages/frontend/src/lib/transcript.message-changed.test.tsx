// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadMessageCard } from "@/components/investigation/transcript/ThreadCards";
import { deriveTranscript } from "./investigation-events";

vi.mock("@/lib/api/hooks/use-thread-tree-orpc", () => ({
	useThreadLinks: () => ({ data: null }),
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useCancelInvestigation: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/components/kit/Surface", () => ({
	Surface: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const base = (seq: number) => ({
	runId: "r",
	branchId: "tree",
	path: [],
	seq,
	ts: "2026-12-01T10:00:00.000Z",
});
const peer = { peerId: "b", peerTitle: "Beta", peerLink: "/threads/b" };
const sent = {
	kind: "thread_message",
	...base(1),
	...peer,
	direction: "sent",
	type: "message",
	text: "check the pool",
	mode: "queue",
	messageId: "m1",
} as CanonicalEvent;
const changed = (
	seq: number,
	change: "edited" | "removed" | "restored",
	text?: string,
) =>
	({
		kind: "thread_message_changed",
		...base(seq),
		...peer,
		messageId: "m1",
		change,
		...(text ? { text } : {}),
	}) as CanonicalEvent;

const derive = (events: CanonicalEvent[]) =>
	deriveTranscript(events, { nodes: () => true }).flatMap((i) =>
		i.kind === "node" ? [i] : [],
	);

/** The sent message's card as the transcript would draw it. */
async function card(events: CanonicalEvent[]) {
	const items = derive(events);
	expect(items.map((i) => i.event.kind)).toEqual(["thread_message"]);
	const [item] = items;
	await act(async () =>
		root.render(
			<ThreadMessageCard
				event={
					item?.event as Extract<CanonicalEvent, { kind: "thread_message" }>
				}
				changed={item?.changed}
			/>,
		),
	);
	return container.textContent ?? "";
}

describe("the sender's card after the user changes a waiting message", () => {
	it("says you edited it and shows the new words", async () => {
		const text = await card([sent, changed(2, "edited", "check the queue")]);
		expect(text).toContain("you edited it");
		expect(text).toContain("check the queue");
		expect(text).not.toContain("check the pool");
	});

	it("says you removed it", async () => {
		const text = await card([sent, changed(2, "removed")]);
		expect(text).toContain("you removed it");
		expect(text).toContain("check the pool");
	});

	it("says neither after Undo", async () => {
		const text = await card([
			sent,
			changed(2, "removed"),
			changed(3, "restored"),
		]);
		expect(text).toContain("check the pool");
		expect(text).not.toContain("you removed it");
		expect(text).not.toContain("you edited it");
	});

	it("keeps you edited it after a removal of edited words is undone", async () => {
		const text = await card([
			sent,
			changed(2, "edited", "check the queue"),
			changed(3, "removed"),
			changed(4, "restored"),
		]);
		expect(text).toContain("you edited it");
		expect(text).toContain("check the queue");
		expect(text).not.toContain("you removed it");
	});

	it.each([
		["edited", "You edited a waiting message between this thread and Beta"],
		["removed", "You removed a waiting message between this thread and Beta"],
	] as const)(
		"shows its own line when the card isn't in the events read (%s)",
		async (change, line) => {
			const items = derive([
				changed(9, change, change === "edited" ? "new" : undefined),
			]);
			expect(items.map((i) => i.event.kind)).toEqual([
				"thread_message_changed",
			]);
			const { ThreadMessageChangedNode } = await import(
				"@/components/investigation/transcript/TreeNodes"
			);
			const Node = ThreadMessageChangedNode as unknown as (p: {
				event: CanonicalEvent;
			}) => ReactNode;
			await act(async () =>
				root.render(<Node event={items[0]?.event as CanonicalEvent} />),
			);
			expect(container.textContent).toBe(line);
		},
	);
});

// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PRVIEW 1 (X9): a reply draft belongs to one PR and one conversation, survives navigation and
 * a refused post, and Ctrl/Cmd+Enter posts it once. Seam: the ReviewReply component with the API faked.
 */
import type { PrReviewThread } from "@prismalens/contracts";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
	type ApiRequest,
	type RenderedApp,
	renderWithApp,
} from "@/test/render";
import { ReviewReply } from "./ReviewReply";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const thread = (id: string): PrReviewThread => ({
	id,
	path: "src/a.ts",
	line: 3,
	author: "alice",
	resolved: false,
	outdated: false,
	excerpt: "Please fix",
	replies: 0,
});

let app: RenderedApp | undefined;
afterEach(async () => {
	await app?.unmount();
	app = undefined;
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const box = (c: HTMLElement) =>
	c.querySelector<HTMLTextAreaElement>('[data-testid="pr-review-reply-input"]');

async function type(el: HTMLTextAreaElement, text: string) {
	await act(async () => {
		const set = Object.getOwnPropertyDescriptor(
			window.HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		set?.call(el, text);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
async function press(el: HTMLElement, init: KeyboardEventInit) {
	await act(async () => {
		el.dispatchEvent(
			new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	});
}

const ui = (prId: string, threadId: string, account?: string) => (
	<ReviewReply
		threadId="thread-1"
		prId={prId}
		thread={thread(threadId)}
		account={account}
		onPosted={() => {}}
	/>
);

describe("ReviewReply drafts and submit (PRVIEW 1)", () => {
	it("keeps a half-written reply through closing the row, and keeps the other conversation's empty", async () => {
		app = await renderWithApp(ui("pr-keep", "conv-1"));
		await type(box(app.container) as HTMLTextAreaElement, "half a reply");
		await app.rerender(<div />);
		await app.rerender(ui("pr-keep", "conv-1"));
		expect(box(app.container)?.value).toBe("half a reply");
		await app.rerender(<div />);
		await app.rerender(ui("pr-keep", "conv-2"));
		expect(box(app.container)?.value).toBe("");
		await app.rerender(<div />);
		await app.rerender(ui("pr-other", "conv-1"));
		expect(box(app.container)?.value).toBe("");
	});

	it("Ctrl+Enter posts once with one client key, however many times it is pressed while in flight", async () => {
		const posts: { body: string; clientKey: string }[] = [];
		let release: () => void = () => {};
		app = await renderWithApp(ui("pr-once", "conv-1"), {
			api: {
				"threads.prReviewReply": (req: ApiRequest) => {
					posts.push(req.body as { body: string; clientKey: string });
					return new Promise((resolve) => {
						release = () => resolve({ ok: true, thread: thread("conv-1") });
					});
				},
			},
		});
		const el = box(app.container) as HTMLTextAreaElement;
		await type(el, "Fixed, thanks");
		await press(el, { key: "Enter", ctrlKey: true });
		await press(el, { key: "Enter", ctrlKey: true });
		await press(el, { key: "Enter", metaKey: true });
		await settle();
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({ body: "Fixed, thanks" });
		await act(async () => release());
		await settle();
		expect(box(app.container)?.value).toBe("");
	});

	it("a refused post keeps the draft and its client key, so the retry cannot post twice", async () => {
		const keys: string[] = [];
		app = await renderWithApp(ui("pr-refused", "conv-1"), {
			api: {
				"threads.prReviewReply": (req: ApiRequest) => {
					keys.push((req.body as { clientKey: string }).clientKey);
					return { ok: false, failure: "unreachable", message: "timeout" };
				},
			},
		});
		const el = box(app.container) as HTMLTextAreaElement;
		await type(el, "try again");
		await press(el, { key: "Enter", ctrlKey: true });
		await settle();
		expect(box(app.container)?.value).toBe("try again");
		await press(el, { key: "Enter", ctrlKey: true });
		await settle();
		expect(keys).toHaveLength(2);
		expect(keys[0]).toMatch(/^.{8,100}$/s);
		expect(keys[1]).toBe(keys[0]);
	});

	it("a draft belongs to its account: switching the mounted reply to another account shows that account's empty box, and back restores the first", async () => {
		app = await renderWithApp(ui("pr-acct", "conv-1", "alice"));
		await type(box(app.container) as HTMLTextAreaElement, "from alice");
		await app.rerender(ui("pr-acct", "conv-1", "bob"));
		expect(box(app.container)?.value).toBe("");
		await type(box(app.container) as HTMLTextAreaElement, "from bob");
		await app.rerender(ui("pr-acct", "conv-1", "alice"));
		expect(box(app.container)?.value).toBe("from alice");
		await app.rerender(ui("pr-acct", "conv-1", "bob"));
		expect(box(app.container)?.value).toBe("from bob");
	});

	it("a post sent while the reply is on one account does not carry its client key to the other account", async () => {
		const keys: string[] = [];
		app = await renderWithApp(ui("pr-acct-key", "conv-1", "alice"), {
			api: {
				"threads.prReviewReply": (req: ApiRequest) => {
					keys.push((req.body as { clientKey: string }).clientKey);
					return { ok: false, failure: "unreachable", message: "timeout" };
				},
			},
		});
		await type(box(app.container) as HTMLTextAreaElement, "same words");
		await press(box(app.container) as HTMLTextAreaElement, {
			key: "Enter",
			ctrlKey: true,
		});
		await settle();
		await app.rerender(ui("pr-acct-key", "conv-1", "bob"));
		await type(box(app.container) as HTMLTextAreaElement, "same words");
		await press(box(app.container) as HTMLTextAreaElement, {
			key: "Enter",
			ctrlKey: true,
		});
		await settle();
		expect(keys).toHaveLength(2);
		expect(keys[1]).not.toBe(keys[0]);
	});

	it("a reply remounted while its post is in flight shows Posting, and clears the draft when the post succeeds", async () => {
		let release: () => void = () => {};
		app = await renderWithApp(ui("pr-remount", "conv-1"), {
			api: {
				"threads.prReviewReply": () =>
					new Promise((resolve) => {
						release = () => resolve({ ok: true, thread: thread("conv-1") });
					}),
			},
		});
		const send = (c: HTMLElement) =>
			c.querySelector<HTMLButtonElement>(
				'[data-testid="pr-review-reply-send"]',
			);
		const el = box(app.container) as HTMLTextAreaElement;
		await type(el, "still sending");
		await press(el, { key: "Enter", ctrlKey: true });
		await settle();
		await app.rerender(<div />);
		await app.rerender(ui("pr-remount", "conv-1"));
		expect(send(app.container)?.textContent).toBe("Posting");
		expect(send(app.container)?.getAttribute("aria-busy")).toBe("true");
		expect(box(app.container)?.readOnly).toBe(true);
		await act(async () => release());
		await settle();
		expect(box(app.container)?.value).toBe("");
		expect(send(app.container)?.textContent).toBe("Reply");
		expect(send(app.container)?.getAttribute("aria-busy")).toBe("false");
	});
});

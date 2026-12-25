// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { BlockThread } from "@/components/kit/blocks";
import { SendTurn } from "@/components/thread/send-turn";
import { onCompose } from "@/lib/compose";
import type { InboundRow } from "@/lib/inbound-rows";
import { renderWithApp } from "@/test/render";
import { InboundRowView } from "./InboundRow";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const failed: InboundRow = {
	messageId: "m1",
	source: "thread",
	state: "failed",
	arrivedAt: "2026-11-18T10:00:00.000Z",
	text: "Please rebase onto main",
	line: "Not delivered",
	retries: [],
};

const button = (root: ParentNode, name: string) =>
	[...root.querySelectorAll<HTMLButtonElement>("button")].find(
		(b) => b.textContent?.trim() === name,
	);

const watchCompose = () => {
	const seen: string[] = [];
	const off = onCompose((t) => seen.push(t));
	return { seen, off };
};

describe("InboundRowView Send again", () => {
	it("sends the row's own text as a new turn and composes nothing", async () => {
		const sent: string[] = [];
		const send = async (text: string) => {
			sent.push(text);
		};
		const { seen, off } = watchCompose();
		const app = await renderWithApp(
			<SendTurn.Provider value={send}>
				<ul>
					<InboundRowView row={failed} />
				</ul>
			</SendTurn.Provider>,
		);
		const again = button(app.container, "Send again");
		expect(again).toBeDefined();

		await act(async () => again?.click());

		off();
		expect(sent).toEqual(["Please rebase onto main"]);
		expect(seen).toEqual([]);
	});

	it("sends a short message's raw Markdown link, path and newline, not the shortened excerpt", async () => {
		const raw =
			"Rebase onto [main](https://example.com/repo/tree/main)\nsee C:\\work\\repo\\src\\file.ts";
		const sent: string[] = [];
		const app = await renderWithApp(
			<SendTurn.Provider
				value={async (text: string) => {
					sent.push(text);
				}}
			>
				<ul>
					<InboundRowView row={{ ...failed, text: raw }} />
				</ul>
			</SendTurn.Provider>,
		);

		await act(async () => button(app.container, "Send again")?.click());

		expect(sent).toEqual([raw]);
	});

	it("disables Send again and says Sending... while the turn is pending, and sends once", async () => {
		const send = vi.fn(() => new Promise<never>(() => {}));
		const app = await renderWithApp(
			<SendTurn.Provider value={send}>
				<ul>
					<InboundRowView row={failed} />
				</ul>
			</SendTurn.Provider>,
		);
		const again = button(app.container, "Send again");

		await act(async () => again?.click());
		await act(async () => again?.click());

		expect(again?.disabled).toBe(true);
		expect(app.container.textContent).toContain("Sending...");
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("shows the failure and lets Send again be retried after a rejection", async () => {
		const send = vi
			.fn<(text: string) => Promise<unknown>>()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(undefined);
		const app = await renderWithApp(
			<SendTurn.Provider value={send}>
				<ul>
					<InboundRowView row={failed} />
				</ul>
			</SendTurn.Provider>,
		);

		await act(async () => button(app.container, "Send again")?.click());

		expect(
			app.container.querySelector('[role="alert"]')?.textContent,
		).toContain("offline");
		const retry = button(app.container, "Send again");
		expect(retry?.disabled).toBe(false);

		await act(async () => retry?.click());

		expect(send).toHaveBeenCalledTimes(2);
		expect(send).toHaveBeenLastCalledWith("Please rebase onto main");
		expect(app.container.querySelector('[role="alert"]')).toBeNull();
	});
});

describe("InboundRowView Send again for a 500-character excerpt", () => {
	const excerpt = "abcdefghij".repeat(50);
	const original = `${excerpt} and the rest, [link](https://example.com/a)\nC:\\work\\file.ts`;
	const long: InboundRow = { ...failed, messageId: "m-long", text: excerpt };
	const mount = (
		inbound: (req: { params: Record<string, string> }) => unknown,
		send: (text: string) => Promise<void>,
	) =>
		renderWithApp(
			<BlockThread.Provider value="t1">
				<SendTurn.Provider value={send}>
					<ul>
						<InboundRowView row={long} />
					</ul>
				</SendTurn.Provider>
			</BlockThread.Provider>,
			{ api: { "threads.inboundOriginal": inbound } },
		);

	it("reads thread t1's message m-long and sends the full original unchanged", async () => {
		expect(excerpt).toHaveLength(500);
		const asked: Record<string, string>[] = [];
		const sent: string[] = [];
		const app = await mount(
			(req) => {
				asked.push(req.params);
				return { text: original };
			},
			async (text) => {
				sent.push(text);
			},
		);

		await act(async () => button(app.container, "Send again")?.click());
		await vi.waitFor(() => expect(sent).toEqual([original]));

		expect(asked).toEqual([{ id: "t1", messageId: "m-long" }]);
		expect(original.length).toBeGreaterThan(500);
	});

	it.each(["missing", "offline"])(
		"sends nothing when the original is %s, and Edit excerpt composes the excerpt",
		async (reason) => {
			const sent: string[] = [];
			const { seen, off } = watchCompose();
			const app = await mount(
				() => {
					if (reason === "offline") throw new Error("offline");
					return { text: null };
				},
				async (text) => {
					sent.push(text);
				},
			);

			await act(async () => button(app.container, "Send again")?.click());
			await vi.waitFor(() =>
				expect(button(app.container, "Edit excerpt")?.textContent).toBe(
					"Edit excerpt",
				),
			);

			expect(sent).toEqual([]);
			expect(seen).toEqual([]);
			const edit = button(app.container, "Edit excerpt");

			await act(async () => edit?.click());

			off();
			expect(seen).toEqual([excerpt]);
			expect(sent).toEqual([]);
		},
	);
});

describe("InboundRowView on a message sent now", () => {
	const drawn = async (nowBy?: string) =>
		(
			await renderWithApp(
				<ul>
					<InboundRowView row={failed} {...(nowBy ? { nowBy } : {})} />
				</ul>,
			)
		).container.textContent ?? "";

	it("names who sent it now", async () => {
		expect(await drawn("Beta")).toContain(" · sent now by Beta");
	});

	it("says nothing of it otherwise", async () => {
		const text = await drawn();
		expect(text).toContain("Not delivered");
		expect(text).not.toContain("sent now");
	});
});

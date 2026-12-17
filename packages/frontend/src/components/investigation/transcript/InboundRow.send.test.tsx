// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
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
});

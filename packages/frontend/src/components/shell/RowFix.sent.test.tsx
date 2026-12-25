// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import type { ListNode } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { RowFix } from "./RowFix";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
const toast = vi.fn();

const node = (over: Partial<ThreadRow>, status: "failed" | "blocked") =>
	({
		id: "t1",
		thread: { id: "t1", harness: "codex", ...over },
		info: { status },
		at: 0,
	}) as unknown as ListNode;
const fix = () =>
	document.querySelector<HTMLButtonElement>('[data-testid="row-fix"]');
const press = () => act(async () => fix()?.click());

beforeEach(() => {
	toast.mockReset();
	sendFeedbackTo((t) => {
		toast(t);
		return { id: "t", dismiss: () => {}, update: () => {} };
	});
});

describe("a fix that messages the thread's agent", () => {
	it("reads Sent once pressed, sends once, and keeps focus on itself", async () => {
		const sent: unknown[] = [];
		await renderWithApp(<RowFix node={node({}, "failed")} id="needs.retry" />, {
			api: {
				"operator.whoami": { via: "local", scopes: [], reason: null },
				"investigations.message": (r) => {
					sent.push(r.body);
					return { state: "queued" };
				},
			},
		});
		expect(fix()?.textContent).toBe("Retry");
		fix()?.focus();
		await press();
		await vi.waitFor(() => expect(fix()?.textContent).toBe("Sent"));
		expect(fix()?.getAttribute("aria-disabled")).toBe("true");
		expect(document.activeElement).toBe(fix());
		await press();
		expect(sent).toEqual([
			expect.objectContaining({
				text: "Try that again.",
				mode: "queue",
				retry: true,
			}),
		]);
	});

	it.each([
		["unread", "Send again"],
		["waiting", "Send next"],
	] as const)(
		"reads what Retry sends when the row says %s, and still asks for a retry",
		async (sends, label) => {
			const sent: unknown[] = [];
			await renderWithApp(
				<RowFix
					node={node({ retrySends: sends }, "failed")}
					id="needs.retry"
				/>,
				{
					api: {
						"operator.whoami": { via: "local", scopes: [], reason: null },
						"investigations.message": (r) => {
							sent.push(r.body);
							return { state: "queued" };
						},
					},
				},
			);
			expect(fix()?.textContent).toBe(label);

			await press();

			await vi.waitFor(() =>
				expect(sent).toEqual([
					expect.objectContaining({ mode: "queue", retry: true }),
				]),
			);
		},
	);

	it("names the row's failing PR when the status names none", async () => {
		const sent: { text?: string }[] = [];
		const pr = { number: 412, tone: "failing", count: 1 };
		await renderWithApp(
			<RowFix
				node={node({ pr } as Partial<ThreadRow>, "blocked")}
				id="needs.fixChecks"
			/>,
			{
				api: {
					"operator.whoami": { via: "local", scopes: [], reason: null },
					"investigations.message": (r) => {
						sent.push(r.body as { text?: string });
						return { state: "queued" };
					},
				},
			},
		);
		expect(fix()?.textContent).toBe("Fix checks");
		await press();
		await vi.waitFor(() =>
			expect(sent.map((s) => s.text)).toEqual([
				"Checks fail on #412. Find the cause, fix it on that pull request's branch and push.",
			]),
		);
		expect(sent[0]).not.toHaveProperty("retry");
	});

	it("reads Retry again when the message was not sent", async () => {
		await renderWithApp(<RowFix node={node({}, "failed")} id="needs.retry" />, {
			api: {
				"operator.whoami": { via: "local", scopes: [], reason: null },
				"investigations.message": () => {
					throw new Error("offline");
				},
			},
		});
		await press();
		await waitForUi(() => expect(toast).toHaveBeenCalledTimes(1));
		expect(toast.mock.calls[0]?.[0].title).toBe("Message not sent");
		expect(fix()?.textContent).toBe("Retry");
		expect(fix()?.getAttribute("aria-disabled")).toBeNull();
	});
});

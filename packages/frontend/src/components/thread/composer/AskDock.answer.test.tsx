// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk } from "@prismalens/contracts";
import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useOpenThreadAsks } from "@/lib/api/hooks/use-open-thread-asks";
import { renderWithApp } from "@/test/render";
import { AskDock } from "./AskDock";

const THREAD = "00000000-0000-4000-8000-000000000001";
const NONE: CanonicalEvent[] = [];

const merge = (askId: string): PendingAsk => ({
	askId,
	threadId: THREAD,
	kind: "permission",
	requiresHost: false,
	source: { kind: "tool", tool: "pl_pr_finish", requestId: "r-1" },
	title: "Merge PR #7",
	openedAt: "2026-11-11T10:00:00.000Z",
	permission: {
		toolKind: "other",
		options: [],
		input: '{"action":"merge"}',
		action: {
			kind: "merge",
			host: "github",
			repository: "acme/shop",
			number: 7,
			url: "https://github.com/acme/shop/pull/7",
			title: "Round totals",
			base: "main",
			method: "squash",
		},
	},
});

/** The dock as the thread's page feeds it: an ask leaves while its answer is on the way. */
function Dock({ ask }: { ask: PendingAsk }) {
	const { openAsks } = useOpenThreadAsks(THREAD, NONE, [ask]);
	return <AskDock asks={openAsks} threadId={THREAD} agent="Agent" onHost />;
}

const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => onlineManager.setOnline(true));

const app = async (ask: PendingAsk, answerAsk: () => unknown) => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	await renderWithApp(<Dock ask={ask} />, {
		api: {
			"threads.asks": () => ({ asks: [] }),
			"operator.whoami": () => ({
				via: "local",
				scopes: ["admin:access"],
				reason: null,
			}),
			"investigations.answerAsk": answerAsk,
		},
	});
	await vi.waitFor(() => expect(q("ask-dock-allow")).not.toBeNull());
};

it("brings the card back with the reason when its answer does not go through, and clears it on the next try", async () => {
	let refuse = true;
	await app(merge("ask-refused"), () => {
		if (refuse) throw new Error("This ask is no longer waiting.");
		return { outcome: "answered" };
	});
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toBe(
			"This ask is no longer waiting.",
		),
	);
	expect(q("ask-dock-allow")?.hasAttribute("disabled")).toBe(false);

	refuse = false;
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() => expect(q("ask-action")).toBeNull());
	expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("holds the exact input behind the action's mark", async () => {
	await app(merge("ask-input"), () => ({ outcome: "answered" }));
	await act(async () => {
		q("ask-action-why")?.click();
		await vi.dynamicImportSettled();
	});
	expect(q("ask-action-input")?.textContent).toBe('{"action":"merge"}');
});

it("tries an answer at once while the browser says it is offline, never holding it to act later", async () => {
	const sent = vi.fn(() => ({ outcome: "answered" }));
	await app(merge("ask-offline"), sent);
	onlineManager.setOnline(false);
	await act(async () => q("ask-dock-allow")?.click());
	await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
	await vi.waitFor(() => expect(q("ask-action")).toBeNull());

	await act(async () => {
		onlineManager.setOnline(true);
		await new Promise((r) => setTimeout(r, 50));
	});
	expect(sent).toHaveBeenCalledTimes(1);
});

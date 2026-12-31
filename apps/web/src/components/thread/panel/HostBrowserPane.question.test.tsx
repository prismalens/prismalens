// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowserTab, PendingAsk } from "@prismalens/wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AskDock } from "../composer/AskDock";
import { LiveView } from "./HostBrowserPane";

const answer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/hooks/use-previews-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	usePreview: () => false,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: false }),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useAnswerAsk: () => ({ mutate: answer, isPending: false }),
	useAnswerSecret: () => ({ mutate: vi.fn(), isPending: false }),
}));
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("a digit in the focused browser frame reaches the page without answering an open question", async () => {
	const tab: BrowserTab = {
		id: "t1",
		threadId: "th-1",
		url: "https://example.com",
		title: "Example",
		loading: false,
		owner: "human",
		generation: 1,
		lastAction: null,
		busy: false,
	};
	const ask: PendingAsk = {
		askId: "ask-1",
		threadId: "th-1",
		kind: "question",
		requiresHost: false,
		source: { kind: "agent" },
		title: "Question",
		openedAt: "2026-11-11T10:00:00.000Z",
		questions: [
			{
				id: "q1",
				prompt: "Which?",
				multiSelect: false,
				allowOther: false,
				options: [{ id: "a", label: "A" }],
			},
		],
	};
	const input = vi.fn();
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	try {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId="th-1" agent="Claude Code" />
					<LiveView
						tab={tab}
						frame={{
							src: "data:image/jpeg;base64,AA==",
							width: 1000,
							height: 500,
						}}
						flash={null}
						onControl={vi.fn()}
						onInput={input}
					/>
				</TooltipProvider>,
			),
		);
		const frame = container.querySelector<HTMLElement>(
			'[data-testid="browser-frame"]',
		);
		expect(frame).not.toBeNull();
		if (!frame) throw new Error("browser frame missing");
		frame.focus();
		await act(async () =>
			frame.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "1",
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		expect(input).toHaveBeenCalledWith({ kind: "text", text: "1" });
		expect(answer).not.toHaveBeenCalled();
	} finally {
		await act(async () => root.unmount());
		container.remove();
	}
});

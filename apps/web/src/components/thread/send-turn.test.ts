// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { resolved } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";
import { agentRequest, sendKey } from "./send-turn";

const sender = (threadId: string) => {
	const answer = vi.fn<(text: string) => Promise<unknown>>();
	const send = Object.assign((text: string) => answer(text), { threadId });
	return { answer, ask: agentRequest(send) };
};

it("a message that was not sent says so for its own thread and words, and only those clear it", async () => {
	const screen = feedbackScreen();
	const a = sender("a");
	a.answer.mockRejectedValueOnce(new Error("Offline."));
	await a.ask("Commit this");
	expect(a.answer.mock.calls).toEqual([["Commit this"]]);
	expect(screen.shown()).toBe("Message not sent: Offline.");
	resolved(sendKey("b", "Commit this"));
	resolved(sendKey("a", "Push this"));
	expect(screen.standing()).toBe("Message not sent: Offline.");
	resolved(sendKey("a", "Commit this"));
	expect(screen.standing()).toBeNull();
});

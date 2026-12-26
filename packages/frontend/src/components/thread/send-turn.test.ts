// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { feedbackScreen } from "@/test/feedback-screen";
import { agentRequest } from "./send-turn";

const sender = (threadId: string) => {
	const answer = vi.fn<(text: string) => Promise<unknown>>();
	const send = Object.assign((text: string) => answer(text), { threadId });
	return { answer, ask: agentRequest(send) };
};

it("a message that was not sent stays said until that thread takes it, not when it is refused or another thread's is sent", async () => {
	const screen = feedbackScreen();
	const a = sender("a");
	const b = sender("b");
	a.answer.mockRejectedValueOnce(new Error("Offline."));
	await a.ask("Commit this");
	expect(screen.shown()).toBe("Message not sent: Offline.");

	b.answer.mockResolvedValueOnce(undefined);
	await b.ask("Commit this");
	expect(screen.standing()).toBe("Message not sent: Offline.");

	a.answer.mockResolvedValueOnce(false);
	await a.ask("Commit this");
	expect(screen.standing()).toBe("Message not sent: Offline.");

	a.answer.mockResolvedValueOnce(undefined);
	await a.ask("Commit this");
	expect(screen.standing()).toBeNull();
});

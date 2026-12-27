// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createContext, useContext } from "react";
import { compose } from "@/lib/compose";
import { failedWith } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";

/** A message to one thread; the page clears its failure when the thread takes the same words. */
export const sendKey = (threadId: string | undefined, text: string) =>
	`send:${threadId}:${text}`;

/** `threadId` tells its failures from another thread's. */
type Send = ((text: string) => Promise<unknown>) & { threadId?: string };
export const SendTurn = createContext<Send | null>(null);

const pending = new WeakMap<
	NonNullable<React.ContextType<typeof SendTurn>>,
	Map<string, Promise<void>>
>();
export function agentRequest(
	send: React.ContextType<typeof SendTurn>,
	edit = compose,
) {
	return (text: string, editFirst = false) => {
		if (editFirst || !send) return edit(text);
		const requests = pending.get(send) ?? new Map<string, Promise<void>>();
		const previous = requests.get(text);
		if (previous) return previous;
		pending.set(send, requests);
		const request = send(text)
			.then(() => {})
			.catch((error: unknown) => {
				failedWith(error, {
					key: sendKey(send.threadId, text),
					what: "Message not sent",
				});
			})
			.finally(() => requests.delete(text));
		requests.set(text, request);
		return request;
	};
}

export function useAgentRequest(edit = compose) {
	return agentRequest(useContext(SendTurn), edit);
}

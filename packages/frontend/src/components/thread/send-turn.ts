// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createContext, useContext } from "react";
import { compose } from "@/lib/compose";
import { failedWith, resolved } from "@/lib/feedback";

/** Resolves false when the thread refused the message; `threadId` tells its failures from another thread's. */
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
		const key = `send:${send.threadId}:${text}`;
		const request = send(text)
			.then((taken) => {
				if (taken !== false) resolved(key);
			})
			.catch((error: unknown) => {
				failedWith(error, { key, what: "Message not sent" });
			})
			.finally(() => requests.delete(text));
		requests.set(text, request);
		return request;
	};
}

export function useAgentRequest(edit = compose) {
	return agentRequest(useContext(SendTurn), edit);
}

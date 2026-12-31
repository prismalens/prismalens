// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import { ORPCError } from "@orpc/client";
import type { ThreadAsks, ThreadRunQuery } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
/**
 * Thread hooks using oRPC client
 *
 * Type-safe hooks for thread operations using oRPC with TanStack Query.
 */
import {
	type QueryClient,
	useIsMutating,
	useMutation,
	useMutationState,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { setAskError } from "@/lib/ask-errors";
import { dropKept } from "@/lib/ask-kept";
import { resolved } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { resumeFailed, resumeKey } from "@/lib/restart";
import { orpc } from "../orpc-client";
import { compactKey } from "./use-session-orpc";

/**
 * Query key factory for threads
 */
export const threadRunKeys = {
	all: () => orpc.threadRuns.key(),
	lists: () => orpc.threadRuns.list.key(),
	list: (filters: Partial<ThreadRunQuery>) =>
		orpc.threadRuns.list.key({ input: filters }),
	detail: (id: string) => orpc.threadRuns.get.key({ input: { id } }),
	status: (id: string) => orpc.threadRuns.getStatus.key({ input: { id } }),
};

/**
 * Fetch list of threads with optional filters
 */
/** Default staleTime for thread data (30 seconds) */
const THREAD_STALE_TIME = 30_000;

export function useThreadRuns(params?: Partial<ThreadRunQuery>) {
	return useQuery({
		...orpc.threadRuns.list.queryOptions({
			input: params ?? {},
		}),
		staleTime: THREAD_STALE_TIME,
	});
}

/**
 * Fetch a single thread by ID
 */
export function useThread(id: string) {
	return useQuery({
		...orpc.threadRuns.get.queryOptions({
			input: { id },
		}),
		enabled: !!id,
		staleTime: THREAD_STALE_TIME,
	});
}

/**
 * Fetch thread status with polling
 */
export function useThreadStatus(
	id: string,
	options?: { refetchInterval?: number },
) {
	return useQuery({
		...orpc.threadRuns.getStatus.queryOptions({
			input: { id },
		}),
		enabled: !!id,
		staleTime: 5_000, // Shorter staleTime for status (frequently polled)
		refetchInterval: options?.refetchInterval,
	});
}

/** The Stop named a message that is over while the thread went on to another. */
const isSuperseded = (error: unknown): boolean =>
	error instanceof ORPCError &&
	error.status === 409 &&
	(error.data as { disposition?: unknown } | undefined)?.disposition ===
		"superseded";

interface StopThread {
	id: string;
	rootRequestId?: string;
	/** Names the message to stop instead, asked for once when the first one is superseded. */
	superseded?: () => string;
}

/**
 * Stop a thread. With `rootRequestId` it stops only that message; a 409 then means that one is over and
 * nothing was touched, so any refusal reads the thread again and what runs now gets its own Stop.
 */
export function useCancelThread() {
	const queryClient = useQueryClient();
	const ask = orpc.threadRuns.cancel.call;

	return useMutation({
		...orpc.threadRuns.cancel.mutationOptions({
			// A Stop that works answers one refused before it, whichever message each named.
			meta: { saves: (v) => `stop:${(v as { id: string }).id}` },
		}),
		// One mutation for both requests, so only the last refusal is told.
		mutationFn: async ({ superseded, ...input }: StopThread) => {
			try {
				return await ask(input);
			} catch (error) {
				if (!superseded || !isSuperseded(error)) throw error;
				return ask({ ...input, rootRequestId: superseded() });
			}
		},
		onSuccess: (thread) => {
			queryClient.invalidateQueries({ queryKey: threadRunKeys.lists() });
			queryClient.setQueryData(threadRunKeys.detail(thread.id), thread);
		},
		onError: (_error, { id }) => {
			queryClient.invalidateQueries({ queryKey: threadRunKeys.detail(id) });
			queryClient.invalidateQueries({ queryKey: threadRunKeys.lists() });
			// A started thread's card stops it by what these links say.
			queryClient.invalidateQueries({ queryKey: orpc.threadTree.links.key() });
		},
	});
}

/** Take up a run a restart cut off and PrismaLens did not resume (#981): 409 when it was not interrupted or is live. */
export function useResumeThread(
	/** `inline`: the caller shows a refusal itself; else a notice says why. */
	refusal: "toast" | "inline" = "toast",
) {
	const queryClient = useQueryClient();
	const m = useMutation({
		...orpc.threadRuns.resume.mutationOptions({
			meta: { ownError: "Its own toast or the caller's line" },
		}),
		// On the mutation, not the click: Home's row can be gone before the refusal lands.
		onError: refusal === "toast" ? resumeFailed : undefined,
		onSuccess: (_data, { id }) => resolved(resumeKey(id)),
		// Pending until the page has re-read the run, so Resume never reads idle while nothing changed
		// yet; a refusal re-reads it too, so a stale tab drops a Resume whose turn moved on (#1334 L3).
		onSettled: (_data, _error, { id }) =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: threadRunKeys.detail(id),
				}),
				queryClient.invalidateQueries({ queryKey: threadRunKeys.lists() }),
				queryClient.invalidateQueries({ queryKey: orpc.threads.feed.key() }),
			]),
	});
	// Every Resume on a page shares one pending state, so a second button can't fire again (#1101 cat 23).
	const anyPending =
		useIsMutating({ mutationKey: orpc.threadRuns.resume.mutationKey() }) > 0;
	return Object.assign({}, m, { isPending: m.isPending || anyPending });
}

/** What the last start did with the runs a stop cut off (#981); read once per load. */
export function useRestartSummary() {
	return useQuery({
		...orpc.threadRuns.restartSummary.queryOptions({ input: {} }),
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
}

/** Send the operator's message to a live run (#743): 202 queued or sent, 409 once it ended. */
export function useSendThreadMessage() {
	return useMutation(
		orpc.threadRuns.message.mutationOptions({
			meta: { ownError: "The box keeps the text and says why" },
		}),
	);
}

/** The operator's Approve or Deny for the agent's ask (#673 w21): 409 once it no longer waits. */
/** An answer leaves every list at once: the row, the count and the thread (#1101 cat 8 item 3). */
export function useAnswerAsk() {
	const client = useQueryClient();
	const asksKey = orpc.threads.asks.queryKey({ input: {} });
	return useMutation({
		...orpc.threadRuns.answerAsk.mutationOptions({
			meta: { ownError: "The ask's card or the box says why" },
		}),
		// An answer goes now or says why not: held until the browser is online, it would look sent and act later.
		networkMode: "always",
		onMutate: async ({ askId }) => {
			setAskError(askId, null);
			await client.cancelQueries({ queryKey: asksKey });
			const before = client.getQueryData<ThreadAsks>(asksKey);
			if (before)
				client.setQueryData<ThreadAsks>(asksKey, {
					asks: before.asks.filter((a) => a.ask.askId !== askId),
				});
			return { before };
		},
		onError: (e, { askId }, ctx) => {
			setAskError(askId, getErrorMessage(e));
			if (ctx?.before) client.setQueryData(asksKey, ctx.before);
		},
		onSuccess: (_, { askId }) => {
			dropKept(askId);
		},
		onSettled: () => client.invalidateQueries({ queryKey: orpc.threads.key() }),
	});
}

/** How long this device's own answer outranks a status the server has not re-read yet. */
const ANSWERED_HERE_MS = 60_000;

export interface AnsweredHere {
	threadId: string;
	askId: string;
}

/**
 * Asks this device answered in the last minute, read from the answer calls themselves,
 * so the row, the dock, the phone card and the header agree on who answered (#1101 cat 8).
 */
export function useAnsweredHere(): readonly AnsweredHere[] {
	const all = useMutationState({
		filters: { mutationKey: orpc.threadRuns.answerAsk.mutationKey() },
		select: (m) => ({
			status: m.state.status,
			at: m.state.submittedAt,
			vars: m.state.variables as { id?: string; askId?: string } | undefined,
		}),
	});
	const now = Date.now();
	const list = all.flatMap((m) =>
		m.status !== "error" &&
		m.vars?.id &&
		m.vars.askId &&
		now - m.at < ANSWERED_HERE_MS
			? [{ threadId: m.vars.id, askId: m.vars.askId }]
			: [],
	);
	// One array per set of asks, so a list built from it re-sorts only when it changes.
	const kept = useRef(list);
	const key = (l: readonly AnsweredHere[]) => l.map((a) => a.askId).join();
	if (key(kept.current) !== key(list)) kept.current = list;
	return kept.current;
}

/** Hand a run the secret it asked for (#1024): write-only, the value never comes back. */
export function useAnswerSecret() {
	return useMutation({
		...orpc.threadRuns.answerSecret.mutationOptions({
			meta: { ownError: "The line on the ask's card" },
		}),
		networkMode: "always",
	});
}

/** Change a queued message's text before the agent reads it (#1024). */
export function useEditQueuedMessage() {
	return useMutation(
		orpc.threadRuns.editMessage.mutationOptions({
			meta: { ownError: "The line under the queued message" },
		}),
	);
}

/** Take back a queued message before the agent reads it (#1024). */
export function useWithdrawQueuedMessage() {
	return useMutation(
		orpc.threadRuns.withdrawMessage.mutationOptions({
			meta: { ownError: "The line under the queued message" },
		}),
	);
}

/** `/compact`: the agent's own compaction on a paused thread (#1024). */
export function useCompactThread(client: QueryClient) {
	return useMutation(
		{
			...orpc.threadRuns.compact.mutationOptions({
				meta: {
					ownError: "The box says why",
					saves: (v) => compactKey((v as { id: string }).id),
				},
			}),
			onSuccess: (_d, v) =>
				client.invalidateQueries({
					queryKey: threadRunKeys.detail(v.id),
				}),
		},
		client,
	);
}

/** Where a follow-up to `harness` would go and what it would carry; off until another agent is picked. */
export function useHandoffPreview(
	id: string,
	harness: HarnessId | undefined,
	enabled: boolean,
	/** `null` asks for the agent's default, which a return can't put back on its own session (#1168). */
	effort?: string | null,
) {
	return useQuery({
		...orpc.threadRuns.handoff.queryOptions({
			input: {
				id,
				...(harness ? { harness } : {}),
				...(effort === null ? { defaultEffort: true } : {}),
				...(effort ? { effort } : {}),
			},
		}),
		enabled: enabled && !!harness,
		retry: false,
	});
}

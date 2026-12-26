// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import type { HarnessId } from "@prismalens/config/harness";
import type {
	AskAnswer,
	InvestigationQuery,
	ThreadAsks,
} from "@prismalens/contracts";
/**
 * Investigation hooks using oRPC client
 *
 * Type-safe hooks for investigation operations using oRPC with TanStack Query.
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
import { confirmAlways } from "@/lib/confirm-always";
import { getErrorMessage } from "@/lib/get-error-message";
import { resumeFailed } from "@/lib/restart";
import { orpc } from "../orpc-client";
import {
	useRemoveAllowance,
	useSetAllowanceEverywhere,
} from "./use-allowances-orpc";

/**
 * Query key factory for investigations
 */
export const investigationKeys = {
	all: () => orpc.investigations.key(),
	lists: () => orpc.investigations.list.key(),
	list: (filters: Partial<InvestigationQuery>) =>
		orpc.investigations.list.key({ input: filters }),
	detail: (id: string) => orpc.investigations.get.key({ input: { id } }),
	status: (id: string) => orpc.investigations.getStatus.key({ input: { id } }),
};

/**
 * Fetch list of investigations with optional filters
 */
/** Default staleTime for investigation data (30 seconds) */
const INVESTIGATION_STALE_TIME = 30_000;

export function useInvestigations(params?: Partial<InvestigationQuery>) {
	return useQuery({
		...orpc.investigations.list.queryOptions({
			input: params ?? {},
		}),
		staleTime: INVESTIGATION_STALE_TIME,
	});
}

/**
 * Fetch a single investigation by ID
 */
export function useInvestigation(id: string) {
	return useQuery({
		...orpc.investigations.get.queryOptions({
			input: { id },
		}),
		enabled: !!id,
		staleTime: INVESTIGATION_STALE_TIME,
	});
}

/**
 * Fetch investigation status with polling
 */
export function useInvestigationStatus(
	id: string,
	options?: { refetchInterval?: number },
) {
	return useQuery({
		...orpc.investigations.getStatus.queryOptions({
			input: { id },
		}),
		enabled: !!id,
		staleTime: 5_000, // Shorter staleTime for status (frequently polled)
		refetchInterval: options?.refetchInterval,
	});
}

/**
 * Cancel an investigation
 */
export function useCancelInvestigation() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.investigations.cancel.mutationOptions(),
		onSuccess: (investigation) => {
			queryClient.invalidateQueries({ queryKey: investigationKeys.lists() });
			queryClient.setQueryData(
				investigationKeys.detail(investigation.id),
				investigation,
			);
		},
	});
}

/** Take up a run a restart cut off and PrismaLens did not resume (#981): 409 when it was not interrupted or is live. */
export function useResumeInvestigation(
	/** `inline`: the caller shows a refusal itself; else a notice says why. */
	refusal: "toast" | "inline" = "toast",
) {
	const queryClient = useQueryClient();
	const m = useMutation({
		...orpc.investigations.resume.mutationOptions({
			meta: { ownError: "Its own toast or the caller's line" },
		}),
		// On the mutation, not the click: Home's row can be gone before the refusal lands.
		onError: refusal === "toast" ? resumeFailed : undefined,
		// Pending until the page has re-read the run, so Resume never reads idle while nothing changed
		// yet; a refusal re-reads it too, so a stale tab drops a Resume whose turn moved on (#1334 L3).
		onSettled: (_data, _error, { id }) =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: investigationKeys.detail(id),
				}),
				queryClient.invalidateQueries({ queryKey: investigationKeys.lists() }),
				queryClient.invalidateQueries({ queryKey: orpc.threads.feed.key() }),
			]),
	});
	// Every Resume on a page shares one pending state, so a second button can't fire again (#1101 cat 23).
	const anyPending =
		useIsMutating({ mutationKey: orpc.investigations.resume.mutationKey() }) >
		0;
	return Object.assign({}, m, { isPending: m.isPending || anyPending });
}

/** What the last start did with the runs a stop cut off (#981); read once per load. */
export function useRestartSummary() {
	return useQuery({
		...orpc.investigations.restartSummary.queryOptions({ input: {} }),
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
}

/** Send the operator's message to a live run (#743): 202 queued or sent, 409 once it ended. */
export function useSendInvestigationMessage() {
	return useMutation(
		orpc.investigations.message.mutationOptions({
			meta: { ownError: "The box keeps the text and says why" },
		}),
	);
}

/** The operator's Approve or Deny for the agent's ask (#673 w21): 409 once it no longer waits. */
/** An answer leaves every list at once: the row, the count and the thread (#1101 cat 8 item 3). */
export function useAnswerAsk() {
	const client = useQueryClient();
	const asksKey = orpc.threads.asks.queryKey({ input: {} });
	const { mutate: remove } = useRemoveAllowance();
	const { mutate: setEverywhere } = useSetAllowanceEverywhere();
	return useMutation({
		...orpc.investigations.answerAsk.mutationOptions({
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
		onSuccess: ({ standing }, { askId }) => {
			dropKept(askId);
			if (standing)
				confirmAlways(standing, {
					remove,
					widen: (id, done) =>
						setEverywhere({ id, everywhere: true }, { onSuccess: done }),
				});
		},
		onSettled: () => client.invalidateQueries({ queryKey: orpc.threads.key() }),
	});
}

/** How long this device's own answer outranks a status the server has not re-read yet. */
const ANSWERED_HERE_MS = 60_000;

export interface AnsweredHere {
	threadId: string;
	askId: string;
	answer?: AskAnswer;
}

/**
 * Asks this device answered in the last minute, read from the answer calls themselves,
 * so the row, the dock, the phone card and the header agree on who answered (#1101 cat 8).
 */
export function useAnsweredHere(): readonly AnsweredHere[] {
	const all = useMutationState({
		filters: { mutationKey: orpc.investigations.answerAsk.mutationKey() },
		select: (m) => ({
			status: m.state.status,
			at: m.state.submittedAt,
			vars: m.state.variables as
				| { id?: string; askId?: string; answer?: AskAnswer }
				| undefined,
		}),
	});
	const now = Date.now();
	const list = all.flatMap((m) =>
		m.status !== "error" &&
		m.vars?.id &&
		m.vars.askId &&
		now - m.at < ANSWERED_HERE_MS
			? [
					{
						threadId: m.vars.id,
						askId: m.vars.askId,
						...(m.vars.answer ? { answer: m.vars.answer } : {}),
					},
				]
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
		...orpc.investigations.answerSecret.mutationOptions({
			meta: { ownError: "The line on the ask's card" },
		}),
		networkMode: "always",
	});
}

/** Reads the line again once a change to one of its messages settled, refused or not. */
function useReadLineAgain() {
	const queryClient = useQueryClient();
	return () =>
		void queryClient.invalidateQueries({
			queryKey: orpc.investigations.line.key(),
		});
}

/** Change a waiting message before the agent has it, or save an open edit (#1024, #1334). */
export function useEditQueuedMessage() {
	return useMutation(
		orpc.investigations.editMessage.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "The box says why" },
		}),
	);
}

/** Hold a waiting message while it is edited; the line passes it by. */
export function useOpenMessageEdit() {
	return useMutation(
		orpc.investigations.openEdit.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "Its own toast says it wasn't opened" },
		}),
	);
}

/** Store an edit's unfinished words, for a reload or another device. */
export function useKeepMessageEdit() {
	return useMutation(
		orpc.investigations.keepEdit.mutationOptions({
			meta: { ownError: "The words stay in the box" },
		}),
	);
}

/** End an edit without saving it. */
export function useCancelMessageEdit() {
	return useMutation(
		orpc.investigations.cancelEdit.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "Its own toast says the edit is still open" },
		}),
	);
}

/** Take a waiting message out before the agent reads it (#1024). */
export function useWithdrawQueuedMessage(
	onSuccess?: (
		result: { undoMs?: number },
		input: { id: string; messageId: string },
	) => void,
) {
	return useMutation(
		orpc.investigations.withdrawMessage.mutationOptions({
			onSuccess,
			onSettled: useReadLineAgain(),
			meta: { ownError: "The line under the queued message" },
		}),
	);
}

/** Put a message you just removed back where it waited. */
export function useRestoreQueuedMessage() {
	return useMutation(
		orpc.investigations.restoreMessage.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "The toast that says it wasn't undone" },
		}),
	);
}

/** Send a waiting message before the others. */
export function useSendQueuedNow() {
	return useMutation(
		orpc.investigations.sendMessageNow.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "The line under the queued message" },
		}),
	);
}

/** Send a message again that the agent may not have read. */
export function useSendMessageAgain() {
	const queryClient = useQueryClient();
	const readLineAgain = useReadLineAgain();
	return useMutation(
		orpc.investigations.sendMessageAgain.mutationOptions({
			onSettled: (_d, _e, { id }) => {
				readLineAgain();
				// It may have started an idle thread.
				void queryClient.invalidateQueries({
					queryKey: investigationKeys.detail(id),
				});
			},
			meta: { ownError: "The line under the message" },
		}),
	);
}

/** Take a message the agent may not have read off the list; nothing is sent. */
export function useDismissMessage() {
	return useMutation(
		orpc.investigations.dismissMessage.mutationOptions({
			onSettled: useReadLineAgain(),
			meta: { ownError: "The line under the message" },
		}),
	);
}

/** `/compact`: the agent's own compaction on a paused thread (#1024). */
export function useCompactThread(client: QueryClient) {
	return useMutation(
		{
			...orpc.investigations.compact.mutationOptions({
				meta: { ownError: "The box says why" },
			}),
			onSuccess: (_d, v) =>
				client.invalidateQueries({
					queryKey: investigationKeys.detail(v.id),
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
		...orpc.investigations.handoff.queryOptions({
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

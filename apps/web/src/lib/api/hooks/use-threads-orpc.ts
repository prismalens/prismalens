// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Project and no-subject threads (#1020).
 */
import type {
	ThreadAsks,
	ThreadFeed,
	ThreadFeedQuery,
	ThreadRow,
	ThreadStatusInfo,
} from "@prismalens/wire";
import {
	type InfiniteData,
	MutationObserver,
	partialMatchKey,
	type QueryClient,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useReducer } from "react";
import { useTabVisible } from "@/lib/attention/use-attention";
import { type AnyHost, hostOf, hostSession, useHost } from "@/lib/host/session";
import type { OwnError } from "@/lib/save-errors";
import { statusWithAsks } from "@/lib/thread-status";
import { hintComing, refresh, useLiveRefreshInterval } from "../live-refresh";
import { orpc } from "../orpc-client";
import { harnessKeys } from "./use-settings-orpc";
import { useAnsweredHere } from "./use-thread-runs-orpc";

export type ThreadFeedInput = Partial<ThreadFeedQuery>;

export const threadKeys = {
	all: () => orpc.threads.key(),
	lists: () => orpc.threads.list.key(),
};

/** A project's own threads, newest first. */
export function useThreads(params: { repositoryId?: string }) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threads.list.queryOptions({ input: { ...params, limit: 50 } }),
		enabled: !!params.repositoryId,
	});
}

/** The first message starts the thread's run. */
export function useStartThread() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.start.mutationOptions({
			meta: { ownError: "The box keeps the text and says why" },
		}),
		mutationFn: ({
			signal,
			...input
		}: Parameters<typeof orpc.threads.start.call>[0] & {
			signal?: AbortSignal;
		}) => orpc.threads.start.call(input, { signal }),
		onError: () => {
			void queryClient.invalidateQueries({ queryKey: harnessKeys.status() });
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: threadKeys.lists() });
			queryClient.invalidateQueries({ queryKey: orpc.threads.feed.key() });
		},
	});
}

/** A thread's repositories and its deleted worktrees; read each second while they open. */
export function useThreadRoots(id: string, enabled: boolean, opening = false) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threads.roots.queryOptions({ input: { id } }),
		enabled,
		refetchOnMount: "always",
		refetchInterval: opening ? 1_000 : false,
	});
}

/** The ways on from a start that failed or a worktree that was deleted. */
export function useThreadRootActions() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const settled = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: threadKeys.all() }),
			queryClient.invalidateQueries({ queryKey: orpc.threadRuns.key() }),
		]);
	return {
		startAgain: useMutation({
			...orpc.threads.startAgain.mutationOptions({
				meta: { ownError: "The line on the thread's dock" },
			}),
			onSettled: settled,
		}),
		continueInNew: useMutation({
			...orpc.threads.continueInNewWorktree.mutationOptions({
				meta: { ownError: "The line on the thread's dock" },
			}),
			onSettled: settled,
		}),
		stopGone: useMutation({
			...orpc.threads.stopGone.mutationOptions({
				meta: { ownError: "The line on the thread's dock" },
			}),
			onSettled: settled,
		}),
	};
}

const feedOptions = (host: AnyHost, input: ThreadFeedInput) =>
	hostSession(host).orpc.threads.feed.infiniteOptions({
		input: (cursor: number) => ({ ...input, cursor }),
		initialPageParam: 0,
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});

/** Each thread once: a pinned one is on the first page and again at its own place. */
const onceEach = (
	data: InfiniteData<ThreadFeed, number>,
): InfiniteData<ThreadFeed, number> => {
	const seen = new Set<string>();
	return {
		...data,
		pages: data.pages.map((p) => ({
			...p,
			units: p.units.filter((u) => {
				const key = u.threads.map((t) => t.id).join();
				return !seen.has(key) && seen.add(key);
			}),
		})),
	};
};

/** Every thread in its section, a page of units at a time, refetched while anything is live. */
export function useThreadFeed(input: ThreadFeedInput, enabled = true) {
	return useInfiniteQuery({
		...feedOptions(useHost(), input),
		select: onceEach,
		enabled,
		refetchInterval: useLiveRefreshInterval(),
		placeholderData: (prev) => prev,
	});
}

/** When quiet threads settle on their own. */
export function useThreadSettings() {
	const { orpc } = useHost();
	return useQuery(orpc.threads.getSettings.queryOptions({ input: {} }));
}

export function useUpdateThreadSettings(ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.updateSettings.mutationOptions({ meta: { ownError } }),
		onSuccess: (next) => {
			queryClient.setQueryData(
				orpc.threads.getSettings.queryKey({ input: {} }),
				next,
			);
			void queryClient.invalidateQueries({ queryKey: orpc.threads.feed.key() });
		},
	});
}

/** The user's name for a thread; the agent never renames it after this. */
export function useRenameThread(ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.rename.mutationOptions({ meta: { ownError } }),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: threadKeys.all() }),
	});
}

type SettleTarget = { id: string; settled: boolean };
/** A thread's settle, or its return, from the list, a dialog or the palette: one save. */
export const settleKey = ({ id, settled }: SettleTarget) =>
	`${settled ? "settle" : "unsettle"}:${id}`;

export function useSettleThread(ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.settle.mutationOptions({
			meta: { ownError, saves: (v) => settleKey(v as SettleTarget) },
		}),
		// Not awaited: a caller's Undo would wait for the whole list to load.
		onSettled: () => void refreshSettled(queryClient),
	});
}

/** An action on a counted set of threads (#1334 L16): count, apply, undo. */
export function useThreadBatch() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const onSettled = () => refreshThreads(queryClient);
	return {
		count: useMutation(
			orpc.threads.countBatch.mutationOptions({
				meta: { ownError: "The Delete dialog shows it" },
			}),
		),
		apply: useMutation(
			orpc.threads.applyBatch.mutationOptions({
				meta: { ownError: "The Delete dialog shows it" },
				onSettled,
			}),
		),
		undo: useMutation(
			orpc.threads.undoBatch.mutationOptions({
				meta: { ownError: "Its own toast names what failed" },
				onSettled,
			}),
		),
	};
}

/**
 * Marks the thread seen when it opens and again when its run ends, so an
 * outcome watched as it landed never waits in Needs you. A background tab
 * marks nothing until it is shown (#1101 category 3).
 */
export function useVisitThread(id: string | null, ended: boolean) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const visible = useTabVisible();
	const { mutate } = useMutation({
		...orpc.threads.visit.mutationOptions({
			meta: { ownError: "Quiet: the next open marks it seen" },
		}),
		// The stream's `visits` hint re-reads the feed, and its first connect replays it: reading here too doubles it (#1181).
		onSuccess: () => {
			if (!hintComing(queryClient))
				refresh(queryClient, [{ queryKey: orpc.threads.feed.key() }]);
		},
	});
	useEffect(() => {
		if (id && visible) mutate({ id });
	}, [id, ended, visible, mutate]);
}

/** Every open ask across threads, for answering from the list (#1101 category 8). */
export function useThreadAsks(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.threads.asks.queryOptions({ input: {} }),
		enabled,
		refetchInterval: useLiveRefreshInterval(),
	});
}

/** Join independently cached thread status and asks at render time. */
export function useThreadAskState(enabled = true) {
	const { data } = useThreadAsks(enabled);
	const answered = useAnsweredHere();
	return useMemo(() => {
		const asks = new Map<string, ThreadAsks["asks"]>();
		const answeredIds = new Set(answered.map((a) => a.askId));
		for (const entry of data?.asks ?? []) {
			if (answeredIds.has(entry.ask.askId)) continue;
			const list = asks.get(entry.ask.threadId) ?? [];
			list.push(entry);
			asks.set(entry.ask.threadId, list);
		}
		const statusFor = (id: string, info: ThreadStatusInfo) =>
			statusWithAsks(
				id,
				info,
				answered,
				(asks.get(id) ?? []).flatMap((entry) =>
					entry.ended ? [] : [entry.ask],
				),
			);
		return { asks, statusFor };
	}, [data, answered]);
}

const refreshThreads = (queryClient: ReturnType<typeof useQueryClient>) =>
	queryClient.invalidateQueries({ queryKey: threadKeys.all() });

/** A first status read is not restarted by an invalidate, so one sent before the settle would land after it. */
const refreshSettled = async (
	queryClient: ReturnType<typeof useQueryClient>,
) => {
	await queryClient.cancelQueries({ queryKey: orpc.threads.statuses.key() });
	await refreshThreads(queryClient);
};

/**
 * Pin, Archive and "Rename automatically" for a thread menu, built when picked: every list row holds a
 * menu, and a mutation hook per row was a share of the first frame (#1130).
 */
export const threadMenuMutations = {
	pin: (queryClient: QueryClient) =>
		new MutationObserver(queryClient, {
			...hostOf(queryClient).orpc.threads.pin.mutationOptions(),
			onSettled: () => refreshThreads(queryClient),
		}),
	archive: (queryClient: QueryClient) =>
		new MutationObserver(queryClient, {
			...hostOf(queryClient).orpc.threads.archive.mutationOptions({
				meta: { ownError: "The menu shows its own toast" },
			}),
			// Not awaited: a caller's Undo would wait for the whole list to load.
			onSettled: () => void refreshThreads(queryClient),
		}),
	settle: (queryClient: QueryClient) =>
		new MutationObserver(queryClient, {
			...hostOf(queryClient).orpc.threads.settle.mutationOptions({
				meta: {
					ownError: "The menu shows its own toast",
					saves: (v) => settleKey(v as SettleTarget),
				},
			}),
			// Not awaited: a caller's Undo would wait for the whole list to load.
			onSettled: () => void refreshSettled(queryClient),
		}),
	resumeLine: (queryClient: QueryClient) =>
		new MutationObserver(queryClient, {
			...hostOf(queryClient).orpc.threads.resumeScheduled.mutationOptions({
				meta: { ownError: "The menu shows its own toast" },
			}),
			onSettled: () =>
				Promise.all([
					refreshThreads(queryClient),
					queryClient.invalidateQueries({
						queryKey: hostOf(queryClient).orpc.threadRuns.line.key(),
					}),
				]),
		}),
	nameAgain: (queryClient: QueryClient) =>
		new MutationObserver(queryClient, {
			...hostOf(queryClient).orpc.threads.regenerateTitle.mutationOptions({
				meta: { ownError: "The menu shows its own toast" },
			}),
			onSettled: () => refreshThreads(queryClient),
		}),
};

/** Fork here or Side question: a child thread under this one (#1101 category 20). */
export function useForkThread() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.fork.mutationOptions({
			meta: { ownError: "The box or the side question says why" },
		}),
		onSettled: () => refreshThreads(queryClient),
	});
}

/** Continue as thread: a new idle thread holding a sub-agent's work. */
export function useContinueSubagent() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.continueSubagent.mutationOptions({
			meta: { ownError: "The line in the sub-agent's pane" },
		}),
		onSettled: () => refreshThreads(queryClient),
	});
}

/** Keep as thread: a side question becomes a listed fork. */
export function useKeepAside() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.threads.keep.mutationOptions(),
		onSettled: () => refreshThreads(queryClient),
	});
}

const rowIn = (
	data: { pages: ThreadFeed[] } | undefined,
	id: string | null,
): ThreadRow | undefined => {
	for (const page of data?.pages ?? [])
		for (const u of page.units)
			for (const t of u.threads) if (t.id === id) return t;
	return undefined;
};

/**
 * A thread's row: its pin, archive and settle state for the header menu, and its place in the
 * list. One the list's loaded pages do not hold is asked for by itself.
 */
export function useFeedRow(id: string | null): ThreadRow | undefined {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	// Re-read when a feed page changes, so a settle or a pin shows in the header too.
	const [, bump] = useReducer((n: number) => n + 1, 0);
	useEffect(
		() =>
			queryClient.getQueryCache().subscribe((e) => {
				if (
					e.type === "updated" &&
					partialMatchKey(e.query.queryKey, orpc.threads.feed.key())
				)
					bump();
			}),
		[queryClient],
	);
	const list = queryClient.getQueryData(feedOptions(queryClient, {}).queryKey);
	const listed = rowIn(list, id);
	const own = useThreadFeed(id ? { id } : {}, !!id && !!list && !listed);
	const row = listed ?? rowIn(own.data, id);
	if (row) return row;
	for (const [, data] of queryClient.getQueriesData<{ pages: ThreadFeed[] }>({
		queryKey: orpc.threads.feed.key(),
	})) {
		const found = rowIn(data, id);
		if (found) return found;
	}
	return undefined;
}

/** The closed-set status of each named thread (#1101 category 2), refetched while anything is live. */
export function useThreadStatuses(ids: readonly string[]) {
	const { orpc } = useHost();
	const sorted = Array.from(new Set(ids)).sort();
	return useQuery({
		...orpc.threads.statuses.queryOptions({ input: { ids: sorted } }),
		enabled: sorted.length > 0,
		refetchInterval: useLiveRefreshInterval(),
		placeholderData: (prev) => prev,
	});
}

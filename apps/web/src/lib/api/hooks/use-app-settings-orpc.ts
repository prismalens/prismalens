// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_THREAD_CONTEXT_SETTINGS,
	THREAD_TREE_DEFAULTS,
	type ThreadContextSettings,
	type ThreadTreeSettings,
} from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import type { OwnError } from "@/lib/save-errors";

// The routes replace the whole record, so writes run one at a time, each from what the last saved.
let writes: Promise<unknown> = Promise.resolve();
const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
	const next = writes.then(run, run);
	writes = next.catch(() => undefined);
	return next;
};

/** The editors on this computer's PATH, for General → "Open files in". */
export function useEditors() {
	const { orpc } = useHost();
	return useQuery({
		...orpc.settings.editors.list.queryOptions({ input: {} }),
		staleTime: 60_000,
	});
}

/** "Open files in" and "Show pull request status": one stored pair. */
export function useThreadContextSettings() {
	const { orpc } = useHost();
	return useQuery(orpc.settings.threadContext.get.queryOptions({ input: {} }));
}

/** The route replaces both fields, so a change to one keeps the other as read. */
export function useUpdateThreadContextSettings(ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const key = orpc.settings.threadContext.get.queryKey({ input: {} });
	return useMutation({
		mutationKey: ["settings.threadContext.update"],
		meta: { ownError },
		mutationFn: (patch: Partial<ThreadContextSettings>) =>
			inOrder(async () => {
				const saved = await orpc.settings.threadContext.update.call({
					...DEFAULT_THREAD_CONTEXT_SETTINGS,
					...queryClient.getQueryData<ThreadContextSettings>(key),
					...patch,
				});
				queryClient.setQueryData(key, saved);
				return saved;
			}),
		onSuccess: (saved) => queryClient.setQueryData(key, saved),
	});
}

/** Agent → "Agents may start threads", and its caps. */
export function useTreeSettings() {
	const { orpc } = useHost();
	return useQuery(orpc.threadTree.getSettings.queryOptions({ input: {} }));
}

export function useUpdateTreeSettings() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const key = orpc.threadTree.getSettings.queryKey({ input: {} });
	return useMutation({
		mutationKey: ["threadTree.updateSettings"],
		mutationFn: (patch: Partial<ThreadTreeSettings>) =>
			inOrder(async () => {
				const saved = await orpc.threadTree.updateSettings.call({
					...THREAD_TREE_DEFAULTS,
					...queryClient.getQueryData<ThreadTreeSettings>(key),
					...patch,
				});
				queryClient.setQueryData(key, saved);
				return saved;
			}),
		onSuccess: (saved) => queryClient.setQueryData(key, saved),
	});
}

export function useSetHostImages() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.sources.setHostImages.mutationOptions({
			meta: { ownError: "The line under the switch" },
		}),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: orpc.sources.key() });
			queryClient.invalidateQueries({ queryKey: orpc.repositories.key() });
		},
	});
}

/** The git hosts PrismaLens knows, for Add project's source switch. */
export function useGitHosts(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.sources.gitHosts.queryOptions({ input: {} }),
		enabled,
		refetchOnWindowFocus: "always",
		refetchOnMount: "always",
	});
}

/** One host's repositories the resolved credential can see, most recently pushed first. */
export function useHostRepositories(
	host: string | null,
	search: string,
	account?: string,
) {
	const { orpc } = useHost();
	const options = orpc.sources.hostRepositories.queryOptions({
		input: { host: host ?? "", ...(search ? { search } : {}) },
	});
	return useQuery({
		...options,
		queryKey: [...options.queryKey, account],
		enabled: !!host,
		staleTime: 30_000,
	});
}

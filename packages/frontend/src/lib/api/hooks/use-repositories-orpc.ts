// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import type { RunBase } from "@prismalens/contracts";
/**
 * Repository hooks using oRPC client
 */
import {
	type QueryClient,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { orpc } from "../orpc-client";
import { serviceKeys } from "./use-services-orpc";

export const repositoryKeys = {
	all: () => orpc.repositories.key(),
	lists: () => orpc.repositories.list.key(),
	list: (params?: { connectionId?: string; search?: string }) =>
		orpc.repositories.list.key({ input: params ?? {} }),
	detail: (id: string) => orpc.repositories.get.key({ input: { id } }),
};

/**
 * Fetch list of repositories
 */
export function useRepositories(params?: {
	connectionId?: string;
	search?: string;
	limit?: number;
	offset?: number;
	enabled?: boolean;
}) {
	const { enabled = true, ...input } = params ?? {};
	return useQuery({
		...orpc.repositories.list.queryOptions({
			input,
		}),
		enabled,
	});
}

/** The API's page cap; every project is read in pages of this size. */
const REPO_PAGE = 100;

/** The pages `useAllRepositories` reads; a route loader prefetches the same key. */
export const allRepositoriesOptions = () =>
	orpc.repositories.list.infiniteOptions({
		input: (offset: number) => ({ limit: REPO_PAGE, offset }),
		initialPageParam: 0,
		getNextPageParam: (last, pages) => {
			const read = pages.reduce((n, p) => n + p.data.length, 0);
			return last.data.length > 0 && read < last.total ? read : undefined;
		},
	});

/** Every project, page after page, so a list never stops at the API's cap. */
export function useAllRepositories(params?: { enabled?: boolean }) {
	const q = useInfiniteQuery({
		...allRepositoriesOptions(),
		enabled: params?.enabled ?? true,
	});
	const {
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
		fetchNextPage,
	} = q;
	// A failed later page stops the reading; the rows so far stay and `restFailed` offers Retry.
	useEffect(() => {
		if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
			void fetchNextPage();
	}, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
	// The same shape as one page of `useRepositories`, so a caller swaps the hook alone.
	const data = useMemo(
		() =>
			q.data && {
				data: q.data.pages.flatMap((p) => p.data),
				total: q.data.pages.at(-1)?.total ?? 0,
			},
		[q.data],
	);
	return {
		data,
		isLoading: q.isLoading,
		isPending: q.isPending,
		isError: q.isError && !q.data,
		error: q.data ? null : q.error,
		refetch: q.refetch,
		restFailed: isFetchNextPageError ? q.error : null,
		/** Every page is in: nothing more will arrive without a Retry. */
		complete: !!q.data && !hasNextPage,
		readRest: () => void fetchNextPage(),
	};
}

/**
 * Fetch count of unlinked repositories
 */
export function useUnlinkedRepositoryCount() {
	return useQuery(
		orpc.repositories.unlinkedCount.queryOptions({
			input: {},
		}),
	);
}

/**
 * Fetch a single repository by ID
 */
export function useRepository(id: string) {
	return useQuery({
		...orpc.repositories.get.queryOptions({
			input: { id },
		}),
		enabled: !!id,
	});
}

/** What a new thread on this project starts from, read again when the box gains focus (#1239). */
export function useRunBase(id: string | undefined) {
	return useQuery({
		...orpc.repositories.runBase.queryOptions({ input: { id: id ?? "" } }),
		enabled: !!id,
	});
}

/** The run base in the thread panel's own words, so the label before Send matches it after. */
export function runBaseLabel(base: RunBase | undefined): string | null {
	if (!base) return null;
	if (base.workspace === "folder") return "In this folder";
	if (base.branch) return `Run copy of ${base.branch}`;
	return base.head ? `Detached at ${base.head.slice(0, 7)}` : null;
}

/**
 * Pin a saved git host token to a repository, or set Auto with null (#673)
 */
export function useSetRepositoryCredential() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.repositories.setCredential.mutationOptions(),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.all() });
			queryClient.invalidateQueries({ queryKey: serviceKeys.all() });
		},
	});
}

/**
 * Point a service at its code: a folder path or git URL, validated on save
 */
export function useAddRepositorySource() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.repositories.addSource.mutationOptions(),
		onSuccess: (_, variables) => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
			if (variables.serviceId)
				queryClient.invalidateQueries({
					queryKey: serviceKeys.detail(variables.serviceId),
				});
			queryClient.invalidateQueries({ queryKey: serviceKeys.lists() });
			// A service that names its code is the board's fourth setup step.
			queryClient.invalidateQueries({ queryKey: orpc.setup.key() });
		},
	});
}

/**
 * Link a repository to a service
 */
export function useLinkRepository() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.repositories.link.mutationOptions(),
		onSuccess: (_, variables) => afterRepositoryLink(queryClient, variables),
	});
}

/** After a link: the project's own detail carries `services`, so its page refetches too (#1020). */
export function afterRepositoryLink(
	queryClient: QueryClient,
	variables: { id: string; serviceId: string },
) {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() }),
		queryClient.invalidateQueries({
			queryKey: repositoryKeys.detail(variables.id),
		}),
		queryClient.invalidateQueries({
			queryKey: serviceKeys.detail(variables.serviceId),
		}),
		queryClient.invalidateQueries({ queryKey: serviceKeys.lists() }),
	]);
}

/**
 * Unlink a repository from a service
 */
export function useUnlinkRepository() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.repositories.unlink.mutationOptions(),
		onSuccess: (_, variables) => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
			queryClient.invalidateQueries({
				queryKey: repositoryKeys.detail(variables.id),
			});
			queryClient.invalidateQueries({
				queryKey: serviceKeys.detail(variables.serviceId),
			});
			queryClient.invalidateQueries({ queryKey: serviceKeys.lists() });
		},
	});
}

/**
 * Delete an unlinked repository
 */
export function useDeleteRepository() {
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.repositories.delete.mutationOptions(),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
			queryClient.invalidateQueries({ queryKey: serviceKeys.lists() });
		},
	});
}

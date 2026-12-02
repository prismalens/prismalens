// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import type { RunBase } from "@prismalens/contracts";
/**
 * Repository hooks using oRPC client
 */
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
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

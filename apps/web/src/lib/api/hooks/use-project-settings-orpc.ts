// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectSettings } from "@prismalens/wire";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import { terminalStore } from "@/lib/terminal/store";
import { orpc } from "../orpc-client";
import { repositoryKeys } from "./use-repositories-orpc";

const keyOf = (id: string) =>
	orpc.projectSettings.get.queryKey({ input: { id } });

/** Keeps the newest answer: a scan that began before an edit can land after it. */
function keep(queryClient: QueryClient, next: ProjectSettings) {
	queryClient.setQueryData(
		keyOf(next.id),
		(now: ProjectSettings | undefined) =>
			now && now.revision > next.revision ? now : next,
	);
}

/** A project's settings, read again on open and focus so an app value is never an old one. */
export function useProjectSettings(id: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useQuery({
		...orpc.projectSettings.get.queryOptions({ input: { id } }),
		// A read sent before a save can answer after it; the revision says which is newer.
		queryFn: async ({ signal }) => {
			const read = await orpc.projectSettings.get.call({ id }, { signal });
			const held = queryClient.getQueryData<ProjectSettings>(keyOf(id));
			return held && held.revision > read.revision ? held : read;
		},
		refetchOnMount: "always",
		refetchOnWindowFocus: "always",
	});
}

export const SCAN_EVERY_MS = 60_000;

/** Looks for repositories in the project's folder on open, on focus and each minute while visible. */
export function useProjectScan(id: string, enabled: boolean) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useQuery({
		queryKey: orpc.projectSettings.scan.queryKey({ input: { id } }),
		queryFn: async () => {
			const found = await orpc.projectSettings.scan.call({ id });
			keep(queryClient, found);
			return { partial: found.partial };
		},
		enabled,
		retry: false,
		refetchInterval: SCAN_EVERY_MS,
		refetchOnMount: "always",
		refetchOnWindowFocus: "always",
	});
}

export function useUpdateProjectSettings(id: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectSettings.update.mutationOptions({
			meta: { ownError: "The line on the project's page" },
		}),
		onSuccess: (next) => {
			keep(queryClient, next);
			// The composer starts on the project's own "New threads work in".
			void queryClient.invalidateQueries({
				queryKey: orpc.repositories.runBase.key({ input: { id } }),
			});
			// Its Setup and Cleanup commands are listed as scripts.
			void queryClient.invalidateQueries({
				queryKey: orpc.repositories.scripts.key({ input: { id } }),
			});
		},
		// A refused edit was made on old values: read the new ones, the draft stays.
		onError: () => void queryClient.invalidateQueries({ queryKey: keyOf(id) }),
	});
}

export function useLocateProject() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectSettings.locate.mutationOptions({
			meta: { ownError: "The line on the project's page" },
		}),
		onSuccess: (next, { id }) => {
			keep(queryClient, next);
			terminalStore.projectMoved(id);
			// A schedule of this project says whether its folder is there.
			void queryClient.invalidateQueries({ queryKey: orpc.schedules.key() });
			void queryClient.invalidateQueries({ queryKey: repositoryKeys.all() });
			void queryClient.invalidateQueries({
				queryKey: orpc.sources.gitAccess.key(),
			});
		},
	});
}

/** A repository from outside the project's folder joins it, or leaves it; its files stay either way. */
export function useProjectMembers() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const onSuccess = (next: ProjectSettings) => keep(queryClient, next);
	return {
		add: useMutation({
			...orpc.projectSettings.addMember.mutationOptions({
				meta: { ownError: "The line on the project's page" },
			}),
			onSuccess,
		}),
		update: useMutation({
			...orpc.projectSettings.updateMember.mutationOptions({
				meta: { ownError: "The line on the project's page" },
			}),
			onSuccess,
			onError: (_e, { id }) =>
				void queryClient.invalidateQueries({ queryKey: keyOf(id) }),
		}),
		remove: useMutation({
			...orpc.projectSettings.removeMember.mutationOptions({
				meta: { ownError: "The line on the project's page" },
			}),
			onSuccess,
			onError: (_e, { id }) =>
				void queryClient.invalidateQueries({ queryKey: keyOf(id) }),
		}),
	};
}

export function useRenameProject() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectSettings.rename.mutationOptions({
			meta: { ownError: "The line on the project's page" },
		}),
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: repositoryKeys.all() }),
				queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
			]),
	});
}

export function useOpenProjectFolder() {
	const { orpc } = useHost();
	return useMutation(
		orpc.projectSettings.openFolder.mutationOptions({
			meta: { ownError: "The line on the project's page" },
		}),
	);
}

/** The sign shows at once in the page's own cache; every list reads it again. */
export function useSetProjectSign() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.projectSettings.setSign.mutationOptions({
			meta: { ownError: "The line in the sign's panel" },
		}),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: repositoryKeys.all() }),
	});
}

/** Each project's waits, works, pull requests and last use; the thread list's own live topic reads it again. */
export function useProjectActivity() {
	const { orpc } = useHost();
	return useQuery(orpc.threads.byProject.queryOptions({ input: {} }));
}

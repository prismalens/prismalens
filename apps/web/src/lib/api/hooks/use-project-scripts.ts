// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScriptInput } from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";

export type ScriptChange =
	| ({ op: "add" } & ProjectScriptInput)
	| ({ op: "update"; scriptId: string; to?: number } & ProjectScriptInput)
	| { op: "remove"; scriptId: string };

/** A project's scripts: the ones a person saved, then those its folder declares. */
export const useProjectScripts = (projectId: string) => {
	const { orpc } = useHost();
	return useQuery(
		orpc.repositories.scripts.queryOptions({ input: { id: projectId } }),
	);
};

/** Add, change or remove a project's stored script (#1176); the panel and the project read it again. */
export function useEditProjectScript(projectId: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		meta: { ownError: "The script's dialog shows it" },
		mutationFn: (c: ScriptChange) => {
			if (c.op === "remove")
				return orpc.repositories.removeScript.call({
					id: projectId,
					scriptId: c.scriptId,
				});
			if (c.op === "add") {
				const { op: _, ...value } = c;
				return orpc.repositories.addScript.call({ id: projectId, ...value });
			}
			const { op: _, ...value } = c;
			return orpc.repositories.updateScript.call({ id: projectId, ...value });
		},
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.threads.context.key() }),
				queryClient.invalidateQueries({
					queryKey: orpc.repositories.scripts.key(),
				}),
				queryClient.invalidateQueries({
					queryKey: orpc.projectSettings.get.key({ input: { id: projectId } }),
				}),
			]),
	});
}

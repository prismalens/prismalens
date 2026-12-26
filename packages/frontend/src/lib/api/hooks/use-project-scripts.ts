// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScriptInput } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../orpc-client";

export type ScriptChange =
	| ({ op: "add" } & ProjectScriptInput)
	| ({ op: "update"; scriptId: string; to?: number } & ProjectScriptInput)
	| { op: "remove"; scriptId: string };

/** A project's scripts: the ones a person saved, then those its folder declares. */
export const useProjectScripts = (projectId: string) =>
	useQuery(
		orpc.repositories.scripts.queryOptions({ input: { id: projectId } }),
	);

/** Add, change or remove a project's stored script (#1176); the panel and the project read it again. */
export function useEditProjectScript(projectId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		meta: { ownError: "The script's dialog shows it" },
		mutationFn: ({ op, ...c }: ScriptChange) =>
			op === "add"
				? orpc.repositories.addScript.call({
						id: projectId,
						...(c as ProjectScriptInput),
					})
				: op === "update"
					? orpc.repositories.updateScript.call({
							id: projectId,
							...(c as ProjectScriptInput & { scriptId: string }),
						})
					: orpc.repositories.removeScript.call({
							id: projectId,
							scriptId: (c as { scriptId: string }).scriptId,
						}),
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

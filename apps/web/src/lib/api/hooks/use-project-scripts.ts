// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { confirmed } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";

export type ScriptChange =
	| { op: "add"; name: string; command: string }
	| { op: "update"; scriptId: string; name: string; command: string }
	| { op: "remove"; scriptId: string };

/** Add, change or remove a project's stored script (#1176); the panel and the project read it again. */
export function useEditProjectScript(projectId: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		meta: { ownError: "The script's dialog shows it" },
		mutationFn: (c: ScriptChange) =>
			c.op === "add"
				? orpc.repositories.addScript.call({
						id: projectId,
						name: c.name,
						command: c.command,
					})
				: c.op === "update"
					? orpc.repositories.updateScript.call({
							id: projectId,
							scriptId: c.scriptId,
							name: c.name,
							command: c.command,
						})
					: orpc.repositories.removeScript.call({
							id: projectId,
							scriptId: c.scriptId,
						}),
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.threads.context.key() }),
				queryClient.invalidateQueries({
					queryKey: orpc.repositories.scripts.key(),
				}),
			]),
	});
}

/** Removes a stored script at once; the notice's Undo puts it back in its place. */
export function useRemoveProjectScript(projectId: string) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const onSuccess = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: orpc.threads.context.key() }),
			queryClient.invalidateQueries({
				queryKey: orpc.repositories.scripts.key(),
			}),
		]);
	const remove = useMutation({
		...orpc.repositories.removeScript.mutationOptions(),
		onSuccess,
	});
	const restore = useMutation({
		...orpc.repositories.restoreScript.mutationOptions(),
		onSuccess,
	});
	return (script: { id: string; name: string }) =>
		void remove.mutateAsync({ id: projectId, scriptId: script.id }).then(
			({ undo }) =>
				confirmed({
					what: `Removed ${script.name}`,
					action: {
						label: "Undo",
						onClick: () => restore.mutate({ id: projectId, undo }),
					},
				}),
			() => {},
		);
}

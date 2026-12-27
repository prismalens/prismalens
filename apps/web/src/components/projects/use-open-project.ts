// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FolderOpener } from "@/components/shared/folder-opener";
import { useFolderOpener } from "@/components/shared/use-folder-opener";
import { useOperator } from "@/hooks/use-operator";
import { useOpenProjectFolder } from "@/lib/api/hooks/use-project-settings-orpc";
import { failed, failedWith } from "@/lib/feedback";
import { terminalStore, useTerminalState } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";

/** Only the host's own session opens folders, so this browser's system is the folder's. */
const osHere = () =>
	/Win/.test(navigator.platform)
		? "windows"
		: /Mac/.test(navigator.platform)
			? "macos"
			: "linux";

/** Opens a project's folder, or one of its repositories; undefined where this device can't. */
export function useOpenProject(
	id: string,
	{
		memberId,
		off = false,
	}: {
		memberId?: string | undefined;
		/** It has no folder here to open. */
		off?: boolean;
	} = {},
): FolderOpener | undefined {
	const { managesPairing: host } = useOperator();
	const open = useOpenProjectFolder();
	const hasPanel = useTerminalState((s) => s.hosts > 0);
	const terminal = useTerminalAvailability();
	const key = `open:${memberId ?? id}`;
	return useFolderOpener(
		host && !off
			? {
					os: osHere(),
					owner: true,
					open: (editor) =>
						open.mutate(
							{ id, memberId, editor },
							{
								onSuccess: ({ opened }) => {
									if (!opened) failed({ key, what: "The folder did not open" });
								},
								onError: (e) =>
									failedWith(e, { key, what: "The folder did not open" }),
							},
						),
					...(hasPanel && terminal?.available
						? { terminal: () => terminalStore.openProject(id, memberId) }
						: {}),
				}
			: null,
	);
}

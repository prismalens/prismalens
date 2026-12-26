// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DetailsFolder } from "@/components/thread/panel/DetailsActions";
import type { EditorChoice } from "@/components/thread/panel/details.actions";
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

/** Opens a project's folder, or one of its repositories; null where this device can't. */
export function useOpenProject(id: string, memberId?: string) {
	const { managesPairing: host } = useOperator();
	const open = useOpenProjectFolder();
	if (!host) return null;
	const key = `open:${memberId ?? id}`;
	return (editor?: EditorChoice) =>
		open.mutate(
			{ id, memberId, editor },
			{
				onSuccess: ({ opened }) => {
					if (!opened) failed({ key, what: "The folder did not open" });
				},
				onError: (e) => failedWith(e, { key, what: "The folder did not open" }),
			},
		);
}

const noop = () => {};

/** The details box's own Open control, for a project's folder. */
export function OpenProject({
	id,
	memberId,
	name,
	path,
	wide,
}: {
	id: string;
	/** One repository of the project; it has no terminal of its own. */
	memberId?: string;
	name: string;
	path: string;
	wide?: boolean;
}) {
	const open = useOpenProject(id, memberId);
	const hasPanel = useTerminalState((s) => s.hosts > 0);
	const terminal = useTerminalAvailability();
	if (!open) return null;
	return (
		<DetailsFolder
			of={name}
			path={path}
			wide={wide}
			ctx={{
				branch: null,
				host: "other",
				ask: noop,
				openPr: noop,
				openFolder: noop,
				openTerminal: () => terminalStore.openProject(id),
				opener: { os: osHere(), owner: true, open },
				facts: {
					is: {
						folder: true,
						terminal: !memberId && hasPanel && !!terminal?.available,
					},
				},
			}}
		/>
	);
}

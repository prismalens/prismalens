// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { orpc } from "@/lib/api/orpc-client";
import { failed, failedWith, resolved } from "@/lib/feedback";
import { ownError } from "@/lib/save-errors";

/** Says why the host opened nothing; opening the same thing later clears it. */
export async function openOnHost(
	call: Promise<{ opened: boolean }>,
	f: { key: string; what: string; next?: string; elsewhere?: string },
): Promise<void> {
	try {
		if ((await call).opened) resolved(f.key);
		else failed({ key: f.key, what: f.what, next: f.next });
	} catch (e) {
		// Only the owner-only refusal says host-only; any other failure carries its own text.
		if ((e as { code?: string } | null)?.code === "FORBIDDEN")
			failed({
				key: f.key,
				what: "Opens only on the host",
				next: f.elsewhere,
			});
		else failedWith(e, { key: f.key, what: f.what });
	}
}

/**
 * Opens a file in the host's editor, off the host it says to copy the path. `path` is from `root`,
 * one of the thread's folders, else from the folder the agent starts in.
 */
export function openInEditor(
	runId: string,
	path: string,
	at?: number,
	root?: string,
) {
	void openOnHost(
		ownError(
			"openOnHost says what failed",
			orpc.runWorkspaces.openInEditor.call({
				id: runId,
				path,
				...(root ? { root } : {}),
				...(at ? { line: at } : {}),
			}),
		),
		{
			key: `open:${runId}:${path}`,
			what: "No editor opened",
			next: "Set one under Settings, General.",
			elsewhere: "Copy the path to open it where you work.",
		},
	);
}

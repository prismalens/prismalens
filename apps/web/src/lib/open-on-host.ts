// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { failed, failedWith, resolved } from "@/lib/feedback";
import { type AnyHost, hostSession } from "@/lib/host/session";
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

/** Opens a workspace path in the host's editor; off the host it says to copy the path. */
export function openInEditor(
	host: AnyHost,
	runId: string,
	path: string,
	at?: number,
) {
	void openOnHost(
		ownError(
			"openOnHost says what failed",
			hostSession(host).orpc.runWorkspaces.openInEditor.call({
				id: runId,
				path,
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

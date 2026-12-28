// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Artifact, type CanonicalEvent, rowKey } from "@prismalens/wire";

let opener: HTMLElement | null = null;

/** The control that opened the Page pane; Escape gives it focus back. */
export function rememberPageOpener(el: HTMLElement | null) {
	opener = el;
}

export function returnToPageOpener() {
	if (opener?.isConnected) opener.focus();
	opener = null;
}

/** The page the loaded events hold at `key`. */
export function pageAt(
	events: readonly CanonicalEvent[],
	key: string,
): Artifact | undefined {
	const event = events.find(
		(e) => e.kind === "artifact_published" && rowKey(e.branchId, e.seq) === key,
	);
	return event?.kind === "artifact_published" ? event.artifact : undefined;
}

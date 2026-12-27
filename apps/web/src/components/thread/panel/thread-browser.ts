// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { failedWith, resolved } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { type AnyHost, hostSession, perHost } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";

/** The tab something outside the pane wants it on, kept until a pane of that thread takes it (#1411). */
const picks = perHost(() => ({
	waiting: new Map<string, string>(),
	listeners: new Set<() => void>(),
}));

export function pickBrowserTab(
	host: AnyHost,
	threadId: string,
	tab: string,
): void {
	const { waiting, listeners } = picks(host);
	waiting.set(threadId, tab);
	for (const l of listeners) l();
}

/** Gives `take` the waiting tab, now and whenever one arrives. */
export function onBrowserPick(
	host: AnyHost,
	threadId: string,
	take: (tab: string) => void,
): () => void {
	const { waiting, listeners } = picks(host);
	const check = () => {
		const tab = waiting.get(threadId);
		if (tab === undefined) return;
		waiting.delete(threadId);
		take(tab);
	};
	listeners.add(check);
	check();
	return () => listeners.delete(check);
}

/** Opens a link as a tab of the thread's browser, in front in its pane. */
export async function openBeside(
	host: AnyHost,
	threadId: string,
	url: string,
): Promise<void> {
	const key = `browser:${threadId}:Could not open the page`;
	try {
		const tab = await ownError(
			"Its own toast names what failed",
			hostSession(host).client.browser.open({ id: threadId, url }),
		);
		resolved(key);
		pickBrowserTab(host, threadId, tab.id);
	} catch (e) {
		failedWith(e, {
			key,
			what: "Could not open the page",
		});
	}
}

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { hashKey, type Mutation, MutationCache } from "@tanstack/react-query";
import { ConnectionError } from "@/lib/api/orpc-client";
import { failed, isShown, resolved } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";

/** Where a save's failure is shown, or why it stays quiet; without one, a toast says it. */
export type OwnError = string;

declare module "@tanstack/react-query" {
	interface Register {
		mutationMeta: {
			ownError?: OwnError;
			/** Settings shows no "Saved" for it. */
			notASave?: boolean;
		};
	}
}

/** How long a dropped connection gets to draw its own line before a toast says it. */
export const BANNER_WAIT_MS = 1_500;

/** Says why a save failed, once per message while it shows; a lost connection's own line says it instead. */
export async function tellSaveError(
	error: unknown,
	key: string,
): Promise<void> {
	if (error instanceof ConnectionError) {
		await new Promise((done) => setTimeout(done, BANNER_WAIT_MS));
		if (document.documentElement.hasAttribute("data-reconnecting")) return;
	}
	const what = getErrorMessage(error);
	if (!isShown(what)) failed({ key, what });
}

/** The fields that say which thing a save changes; the rest are the values it writes. */
const TARGET = /^(id|key|name|path|repo|slug)$|Id$/;

/** The save a mutation makes, of which thing and field, so only the same save clears its failure. */
function saveKey(m: Mutation<unknown, unknown, unknown, unknown>): string {
	if (!m.options.mutationKey) return `save:${m.mutationId}`;
	const v = m.state.variables;
	const of =
		typeof v === "object" && v !== null
			? Object.entries(v).map(([k, x]) => (TARGET.test(k) ? [k, x] : k))
			: typeof v;
	return `save:${hashKey([m.options.mutationKey, of])}`;
}

/** Every query client takes one, so a failed save is told unless its `meta.ownError` says where. */
export const saveErrors = () =>
	new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			if (!mutation.meta?.ownError)
				void tellSaveError(error, saveKey(mutation));
		},
		onSuccess: (_data, _variables, _context, mutation) => {
			resolved(saveKey(mutation));
		},
	});

/** A write outside a mutation, which no handler sees: names where its failure shows, or why it stays quiet. */
export const ownError = <T>(_why: OwnError, write: T): T => write;

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { MutationCache } from "@tanstack/react-query";
import { showing, toast } from "@/hooks/use-toast";
import { ConnectionError } from "@/lib/api/orpc-client";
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
export async function tellSaveError(error: unknown): Promise<void> {
	if (error instanceof ConnectionError) {
		await new Promise((done) => setTimeout(done, BANNER_WAIT_MS));
		if (document.documentElement.hasAttribute("data-reconnecting")) return;
	}
	const title = getErrorMessage(error);
	if (!showing(title)) toast({ title, variant: "destructive" });
}

/** Every query client takes one, so a failed save is told unless its `meta.ownError` says where. */
export const saveErrors = () =>
	new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			if (!mutation.meta?.ownError) void tellSaveError(error);
		},
	});

/** A write outside a mutation, which no handler sees: names where its failure shows, or why it stays quiet. */
export const ownError = <T>(_why: OwnError, write: T): T => write;

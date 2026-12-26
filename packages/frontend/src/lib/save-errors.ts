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
			/** The save's name where its fields can't say it: a value it writes is an id, or two calls make one save. */
			saves?: string | ((variables: unknown) => string);
		};
	}
}

/** How long a dropped connection gets to draw its own line before a toast says it. */
export const BANNER_WAIT_MS = 1_500;

/** Failures waiting for the banner, by save: the save working meanwhile drops its own. */
const waiting = new Map<string, symbol>();

/** Says why a save failed, once per message while it shows; a lost connection's own line says it instead. */
export async function tellSaveError(
	error: unknown,
	key: string,
): Promise<void> {
	if (error instanceof ConnectionError) {
		const mine = Symbol(key);
		waiting.set(key, mine);
		await new Promise((done) => setTimeout(done, BANNER_WAIT_MS));
		if (waiting.get(key) !== mine) return;
		waiting.delete(key);
		if (document.documentElement.hasAttribute("data-reconnecting")) return;
	}
	const what = getErrorMessage(error);
	if (!isShown(what)) failed({ key, what });
}

/** The save worked, from wherever it was retried: its failure goes, shown or still waiting. */
export function saveWorked(key: string): void {
	waiting.delete(key);
	resolved(key);
}

/** The fields that say which thing a save changes; the rest are the values it writes. */
const TARGET = /^(id|key|name|path|repo|slug)$|Id$/;

/** Which fields a save writes, nested ones by path, without their values. */
const fields = (v: unknown, depth = 0): unknown =>
	typeof v === "object" && v !== null && !Array.isArray(v) && depth < 3
		? Object.fromEntries(
				Object.entries(v).map(([k, x]) => [
					k,
					depth === 0 && TARGET.test(k) ? [x] : fields(x, depth + 1),
				]),
			)
		: null;

/** The save a mutation makes, of which thing and field, so only the same save clears its failure. */
function saveKey(m: Mutation<unknown, unknown, unknown, unknown>): string {
	const { variables } = m.state;
	const saves = m.meta?.saves;
	if (saves) return typeof saves === "string" ? saves : saves(variables);
	if (!m.options.mutationKey) return `save:${m.mutationId}`;
	return `save:${hashKey([m.options.mutationKey, fields(variables)])}`;
}

/** Every query client takes one, so a failed save is told unless its `meta.ownError` says where. */
export const saveErrors = () =>
	new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			if (!mutation.meta?.ownError)
				void tellSaveError(error, saveKey(mutation));
		},
		onSuccess: (_data, _variables, _context, mutation) => {
			saveWorked(saveKey(mutation));
		},
	});

/** A write outside a mutation, which no handler sees: names where its failure shows, or why it stays quiet. */
export const ownError = <T>(_why: OwnError, write: T): T => write;

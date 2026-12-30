// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { inTime } from "../../agents/engine/index.js";

/**
 * `source`, with a beat first and after every `ms` it stays quiet, so a client can tell a
 * silent drop from a quiet stream (#1101 category 12). Ends when `source` or `signal` ends.
 */
export async function* withBeat<T, B>(
	source: AsyncGenerator<T>,
	ms: number,
	signal: AbortSignal | undefined,
	beat: () => B,
): AsyncGenerator<T | B> {
	yield beat();
	let next = source.next();
	try {
		while (!signal?.aborted) {
			const got = await inTime(ms, next, () => "beat" as const);
			if (got === "beat") {
				yield beat();
				continue;
			}
			if (got.done) return;
			yield got.value;
			next = source.next();
		}
	} finally {
		// The source ends on the same abort; awaiting it here could wait on its pending next().
		void source.return(undefined);
	}
}

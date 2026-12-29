// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../host/clock.js";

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
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		while (!signal?.aborted) {
			const quiet = new Promise<"beat">((r) => {
				timer = clock.setTimeout(() => r("beat"), ms);
			});
			const got = await Promise.race([next, quiet]);
			clock.clearTimeout(timer);
			if (got === "beat") {
				yield beat();
				continue;
			}
			if (got.done) return;
			yield got.value;
			next = source.next();
		}
	} finally {
		clock.clearTimeout(timer);
		// The source ends on the same abort; awaiting it here could wait on its pending next().
		void source.return(undefined);
	}
}

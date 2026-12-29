// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Keeps the first of `signals` that arrives, so it does not end the process. The function it
 * returns stops keeping them and answers the one that came, if any.
 */
export function holdStop(
	signals: readonly NodeJS.Signals[],
): () => NodeJS.Signals | undefined {
	let held: NodeJS.Signals | undefined;
	const hold = (signal: NodeJS.Signals) => {
		held ??= signal;
	};
	for (const signal of signals) process.on(signal, hold);
	return () => {
		for (const signal of signals) process.off(signal, hold);
		return held;
	};
}

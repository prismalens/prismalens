// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Lines a text takes at about `perLine` characters a line; no layout is read. */
export function estimateLines(text: string, perLine = 80): number {
	let n = 0;
	for (const l of text.split("\n"))
		n += Math.max(1, Math.ceil(l.length / perLine));
	return n;
}

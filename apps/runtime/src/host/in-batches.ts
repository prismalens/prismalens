// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** `work` over `items`, `size` at a time, results in the items' order. */
export async function inBatches<T, R>(
	items: readonly T[],
	size: number,
	work: (item: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
	return out;
}

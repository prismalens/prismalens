// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A name with the words a search matched marked in it. */
export function Marked({ text, query }: { text: string; query: string }) {
	const words = query
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	if (!words.length) return text;
	// With one capture group, split puts every match at an odd index.
	return text.split(new RegExp(`(${words.join("|")})`, "gi")).map((part, i) =>
		i % 2 ? (
			// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text.
			<mark key={i} className="rounded-sm bg-accent-tint text-text-1">
				{part}
			</mark>
		) : (
			part
		),
	);
}

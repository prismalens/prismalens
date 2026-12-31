// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).

import type { ChipAttrs, ReferenceRef } from "./composer.js";

export const UUID_PATTERN =
	"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

/** A message's event key, `<branch>:<seq>`; plain so it can name the message in a prompt's trusted line. */
export const MESSAGE_KEY = /^[\w.-]{1,120}:\d{1,9}$/;

/** A `message` reference's thread and event key, or null when `id` is not one (#1195). */
export function parseMessageRefId(
	id: string,
): { threadId: string; key: string } | null {
	const m = new RegExp(`^(${UUID_PATTERN})/(.+)$`).exec(id);
	return m?.[1] && m[2] && MESSAGE_KEY.test(m[2])
		? { threadId: m[1], key: m[2] }
		: null;
}

const HASH_KINDS = new Set<ReferenceRef["kind"]>([
	"pull_request",
	"issue",
	"thread",
]);

/** How a chip reads as plain text: on the clipboard, in a recalled line, in `text`. */
export function chipText(a: ChipAttrs): string {
	switch (a.chip) {
		case "command":
			return `/${a.name}`;
		case "ref": {
			if (a.url) return a.url;
			const label = a.ref.label;
			if (/^[#@/]/.test(label)) return label;
			return `${HASH_KINDS.has(a.ref.kind) ? "#" : "@"}${label}`;
		}
		case "quote":
			return `> ${a.quote.text.split("\n")[0]?.slice(0, 120) ?? ""}`;
		case "file":
			return a.pasted ?? `[${a.name}]`;
	}
}
